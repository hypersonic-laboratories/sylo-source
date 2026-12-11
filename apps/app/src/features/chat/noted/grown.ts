/**
 * When a receipt on the page last grew taller, for the rest a press takes (../KeptCapsule tells, and asks).
 *
 *   receiptGrew(Date.now());                    // a capsule's height went up: a sentence saying why a press did nothing, a note shown
 *                                               // as it reads now, "Show all"
 *   if (!restedSinceGrowth(Date.now())) return; // each press on any receipt's actions
 *
 * A capsule that grows pushes down everything under it: the capsules after it in its own reply, and every later reply with theirs.
 * Each reply's capsules rest by themselves (../cards/rest.ts), and know only what moved inside their own reply. So the growth is kept
 * here, for all of them: a finger on its way to a way back in a later reply doesn't land on the one that slid into its place.
 * A capsule drawn for the first time is not growth (rows are drawn as the chat scrolls), and one getting shorter moves nothing under
 * a finger by itself: the turn keeps its height until the list is still (../Messages.tsx).
 */
import { takesPress } from "../cards/rest";

let grewAt: number | undefined;

/** A capsule grew at `now`. */
export function receiptGrew(now: number): void {
  grewAt = now;
}

/** Whether a press at `now` on a receipt's actions counts: not while a receipt has only just grown, or by a clock that ran backwards. */
export function restedSinceGrowth(now: number): boolean {
  return takesPress(grewAt, now);
}
