/**
 * The switch's measures and where its knob stands (./Switch.tsx draws it). Pure, so the knob's stretch is checked without a screen.
 */

/** The track across and high, its padding, and the knob across (pt). */
export const WIDTH = 52;
export const HEIGHT = 32;
export const PAD = 4;
export const KNOB = 24;
export const TRAVEL = WIDTH - 2 * PAD - KNOB;
/** The knob held down: this much of itself across, stretched toward its travel. */
export const KNOB_STRETCH = 1.14;

/**
 * Where the knob's two edges stand (from the track's inner start): at rest at the value's end; held, its far edge reaches toward the other end
 * and the near edge stays.
 */
export function knobEdges(value: boolean, pressed: boolean): { start: number; end: number } {
  const reach = pressed ? KNOB * KNOB_STRETCH - KNOB : 0;
  return value ? { start: TRAVEL - reach, end: TRAVEL + KNOB } : { start: 0, end: KNOB + reach };
}

/** How far the knob reaches past itself when fully stretched (pt). */
export const KNOB_REACH = KNOB * KNOB_STRETCH - KNOB;

/**
 * The knob's start and width from where it is along its travel (`at`, 0 at the start, 1 at the end) and how stretched it is (`stretch`, 0 to 1):
 * it grows toward the end it is away from, so at the start its far edge leads and at the end its near one does, and in between it is both.
 */
export function knobFrame(at: number, stretch: number): { start: number; width: number } {
  "worklet";
  const extra = KNOB_REACH * stretch;
  return { start: at * TRAVEL - extra * at, width: KNOB + extra };
}
