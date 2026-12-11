/**
 * The reveal cover of a streaming block (./StreamingText): an opaque veil over everything after the words on screen, so a word is never shown
 * before its fade. A block mounts covered whole while it is written, and the cover follows the text's end as each commit measures it.
 *
 * Once the block is no longer being written the cover always goes, measured or not: a block whose end was never measured (its marker not laid out,
 * or a platform that measures nothing) would otherwise keep the whole cover over its finished words, as nothing would ever differ from the last
 * measure.
 */
import type { TextEnd } from "./textEnd";

/** What a commit does to the cover: leave it, or set it to the measured end (`null` clears it). */
export type CoverStep = { readonly set: false } | { readonly set: true; readonly to: TextEnd | null };

export function coverStep(animate: boolean, at: TextEnd | null, last: TextEnd | null): CoverStep {
  if (!animate) return { set: true, to: null };
  return sameEnd(at, last) ? { set: false } : { set: true, to: at };
}

/** Whether two measured ends are the same place, to the hundredth of a point; two unmeasured ends are the same. */
export function sameEnd(a: TextEnd | null, b: TextEnd | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.height - b.height) < 0.01;
}
