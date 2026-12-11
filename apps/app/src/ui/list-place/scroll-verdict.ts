/**
 * Whether a scroll event of a view with a held place is the hold's own write or somebody else's (PlaceScrollView: Today, Library, Feed, Ideas on Android). Pure, so the
 * rule is tested (./scroll-verdict.test.ts) and the view only supplies what it knows.
 *
 * The hold writes absolute offsets (`apply`) and records each one as it writes it. An event at one of them is the write landing, however many were written before the
 * first event arrived. Any other event that moves the view by more than a point is the person's (a wheel notch, a key, the scroll bar, TalkBack) and wins against a hold, as
 * a drag does: the hold lets go and does not put the place back. The view's own clamp (the content became shorter than the offset: a text size, a row shrinking) is neither.
 */

/** A move of no more than this (pt) is the rounding of the view's offset, not a scroll. */
export const TAKEN_SLOP = 1;
/** How many writes of the hold are waited for at most (they land in order). */
export const WRITTEN_KEPT = 4;

export type ScrollVerdict = "scroll" | "taken";

/** The hold writes `target`: its event is waited for. */
export function holdWrote(written: readonly number[], target: number): number[] {
  const next = [...written.filter((t) => Math.abs(t - target) > TAKEN_SLOP), target];
  return next.length > WRITTEN_KEPT ? next.slice(next.length - WRITTEN_KEPT) : next;
}

/** One scroll event at `y`, `was` being the offset the view stood at before it (the last event, or the last write). */
export function scrollVerdict(i: { held: boolean; y: number; was: number; written: readonly number[]; content: number; view: number }): {
  verdict: ScrollVerdict;
  written: number[];
} {
  if (!i.held) return { verdict: "scroll", written: [] };
  // the landing of a write of the hold's: it and the writes before it (they land in order) are done with
  const at = i.written.findIndex((t) => Math.abs(t - i.y) <= TAKEN_SLOP);
  if (at >= 0) return { verdict: "scroll", written: i.written.slice(at + 1) };
  const clamp = i.y < i.was && i.was > Math.max(0, i.content - i.view) + TAKEN_SLOP;
  if (Math.abs(i.y - i.was) > TAKEN_SLOP && !clamp) return { verdict: "taken", written: [] };
  return { verdict: "scroll", written: [...i.written] };
}
