/**
 * Following the end of the chat (Transcript.tsx and its web twin): when the list carries itself down to the newest words, when it leaves
 * you where you are, and when the jump-to-latest circle shows. Apart from the list so the decisions are tested without a screen.
 *
 * The rules, as a messages app keeps them:
 * - At the end (or within PIN_SLOP of it) you're pinned: a reply that grows past the bottom of the screen carries the list with it, word
 *   by word, so its newest line always shows above the composer. A new row of Sylo's that lands under the fold is brought up with one
 *   glide.
 * - Scrolled up to read, you're away: nothing moves under you. The circle shows, with a dot once something new has come in below.
 * - Your own scrolling decides which, by one rule on every platform (./end-follow.ts: the pin, and `scrollStep` for a scroll that is no drag): a drag
 *   breaks it, so does an offset that falls while the end moves away, whatever the input, and reaching the end returns it.
 *   Growth never moves the offset, so it never counts as you leaving: a long chunk of words arriving at once can't strand the list.
 * - Nothing follows while your finger is on the list: that scroll is yours to finish.
 * - A new row at the end, and the last row growing, are followed while you're pinned: the end of the chat always shows. A row higher up
 *   growing is followed only while Sylo's turn is live (and a beat after, for the word it held back); one that grows by your hand (a
 *   ledger you open) keeps its own rules (./reveal.ts), and the circle offers the way down.
 */

/** pt from the end that still counts as at the end. */
export const PIN_SLOP = 80;
/** pt from the end that is the end itself (rounding, a hairline of clamp). */
export const AT_END = 2;
/** After a live turn stops growing, how long its last layout (the word it held back, the ledger's last tick) is still followed. */
export const LIVE_TAIL_MS = 600;

/** How far the end of the list is below the bottom of what shows (pt; 0 when it shows). */
export function endGap({ contentLength, scrollLength, scroll }: { contentLength: number; scrollLength: number; scroll: number }): number {
  return Math.max(0, contentLength - scrollLength - scroll);
}

/** Phone: whether you're away once your drag (or its fling) has come to rest. */
export function awayAtRest(gap: number): boolean {
  return gap > PIN_SLOP;
}

export type FollowMove = "none" | "instant" | "glide";

/**
 * What the list does when a row has changed size (or the end moved some other way):
 * - "instant": the end grew, follow it in the same frame (a glide restarted on every word would judder);
 * - "glide": a new row came in at the end, one animated scroll brings it up;
 * - "none": you're away, your finger's on the list, a row above the end grew with nothing live, or the end already shows.
 */
export function followMove({
  away,
  dragging,
  live,
  gap,
  newRow,
  atEnd,
}: {
  away: boolean;
  dragging: boolean;
  live: boolean;
  gap: number;
  newRow: boolean;
  /** The row that changed is the last one. */
  atEnd: boolean;
}): FollowMove {
  if (away || dragging || gap <= AT_END) return "none";
  if (newRow) return "glide";
  return atEnd || live ? "instant" : "none";
}

/**
 * A row measured for the first time at or near the bottom of what shows (within PIN_SLOP), in a list the reader follows, is an arrival at its end even when the typing dots (or another
 * row) sit after it: such a row is not the last, and taken for one that merely settled it left the pinned thread standing while the burst went on below.
 */
export function arrivedBelow({
  first,
  away,
  placed,
  top,
  shownBottom,
}: {
  first: boolean;
  away: boolean;
  placed: boolean;
  top: number;
  shownBottom: number;
}): boolean {
  return first && placed && !away && top >= shownBottom - PIN_SLOP;
}

/**
 * A new last row in a list the reader follows (the typing dots after a send, a reply's first row, a card) is an arrival at its end whether or not the list ever tells us its size:
 * a row of a kind already measured is drawn at the size learned from the last one, so it measures what it was guessed to be and no size event comes, and the end moved
 * away with nothing to follow it. Another chat's rows (the old last row is gone) and a window's newer page are not arrivals, and a reader who is away or has a hand on the list is not taken.
 */
export function newLastRow({
  seen,
  last,
  stillThere,
  away,
  windowed,
  hand,
}: {
  seen: string | undefined;
  last: string | undefined;
  stillThere: boolean;
  away: boolean;
  windowed: boolean;
  hand: boolean;
}): boolean {
  return seen !== undefined && last !== undefined && seen !== last && stillThere && !away && !windowed && !hand;
}

/** Growth of the end beyond this many pt (a page written at once, a card opening) comes up as the eased reveal: word by word growth is under it and follows at once. */
export const GROW_CUT_PT = 96;

/** How a pinned list follows the end growing by `gap`: a line or two at once (a streaming reply), a block over the reveal, never a cut of the whole block in one frame. */
export function growMove({ gap, viewport, reduced }: { gap: number; viewport: number; reduced: boolean }): "instant" | "reveal" {
  return gap > GROW_CUT_PT && revealed({ gap, viewport, reduced }) ? "reveal" : "instant";
}

/** Whether the jump-to-latest circle shows: the end is out of view and the list isn't already on its way there. */
export function jumpShown({ gap, away, live, hasRows }: { gap: number; away: boolean; live: boolean; hasRows: boolean }): boolean {
  if (!hasRows || gap <= PIN_SLOP) return false;
  // pinned to a live reply: the list follows it, so a gap is only ever a frame old
  return away || !live;
}

/** Whether the circle carries its "something new" dot: set when the end grows while you're away, cleared once you're back. */
export function freshBelow({ fresh, away, grew }: { fresh: boolean; away: boolean; grew: boolean }): boolean {
  if (!away) return false;
  return fresh || grew;
}

/** A send aims at the end in every frame until this many measures of the content in a row agree and the list stands at its end. */
export const AIM_AGREE = 2;
/** The most frames a send aims for (a bound: a thread whose content never stops changing is the follower's from then on). */
export const AIM_MAX_FRAMES = 90;
/**
 * One frame of a send's aim at the end, decided by what is measured and not by a clock: `agreed` counts the measures in a row that read the same content with the list at
 * its end. It returns the count after this measure, and -1 once the aim is done (enough agreed, or the bound was reached).
 */
export function aimSettled(i: { last: number; content: number; gap: number; agreed: number; frame: number }): { agreed: number } {
  const agreed = i.content === i.last && i.gap <= AT_END ? i.agreed + 1 : 0;
  return { agreed: agreed >= AIM_AGREE || i.frame >= AIM_MAX_FRAMES ? -1 : agreed };
}

/** How long (ms) a new row at the end takes to scroll into view while pinned (the typing dots, a reply's first line). */
export const REVEAL_MS = 150;
/** Farther from the end than this many viewports the move is a cut: a glide that long is a ride, not a reveal. */
export const REVEAL_MAX_VIEWPORTS = 1.5;

/** The default ease `cubic-bezier(0.4, 0, 0.2, 1)` at time t of 0..1 (progress of the move), solved for its x by Newton and bisection. */
export function revealEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = [0.4, 0, 0.2, 1];
  const at = (a: number, b: number, u: number) => 3 * a * (1 - u) * (1 - u) * u + 3 * b * (1 - u) * u * u + u * u * u;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 24; i++) {
    const x = at(x1, x2, u);
    if (Math.abs(x - t) < 1e-5) break;
    if (x < t) lo = u;
    else hi = u;
    u = (lo + hi) / 2;
  }
  return at(y1, y2, u);
}

/** Whether a move to the end is a reveal (animated over REVEAL_MS) or a cut: a gap within reach of the viewport, and no reduced motion. */
export function revealed({ gap, viewport, reduced }: { gap: number; viewport: number; reduced: boolean }): boolean {
  return !reduced && gap > AT_END && gap <= viewport * REVEAL_MAX_VIEWPORTS;
}

/** Where a reveal that began at `from` stands after `elapsed` ms when the end is at `end` now: aimed at the end as it is, so an end that moves mid-way stretches the move. */
export function revealOffset({ from, end, elapsed }: { from: number; end: number; elapsed: number }): number {
  return from + (end - from) * revealEase(Math.min(1, elapsed / REVEAL_MS));
}
