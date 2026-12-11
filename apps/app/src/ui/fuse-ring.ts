/** The fuse's ring as numbers (./Fuse.tsx draws it). Pure, so it is checked without a screen. */

/** The ring across, and its stroke (pt). */
export const FUSE = 14;
export const STROKE = 1.75;
export const R = (FUSE - STROKE) / 2;
/** The ring's length: its arc's dash. */
export const AROUND = 2 * Math.PI * R;

/** The arc's dash offset for `left` (1 whole, 0 gone; held at those ends). */
export function fuseOffset(left: number): number {
  "worklet";
  return AROUND * (1 - Math.min(1, Math.max(0, left)));
}
