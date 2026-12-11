/**
 * Where the dots of the globe's dotted lines sit: fixed to the line, the way a dotted line is printed on a desk globe, so turning the
 * globe carries every dot with it and nothing crawls along a line under your finger. The only motion of a dot along its line is the
 * flow (from you outward, on the ambient clock), and it is the same for every line, whatever the camera does.
 *
 * Why not on the screen: dots were once dropped every DOT pt of the line as it showed on the stage, starting from each line's first
 * page. A turn foreshortens a line toward the rim and a pinch stretches it, so every dot after the first slid along its line each frame
 * the globe moved, faster the further along it was: the lines shimmered and broke up while you turned it, worst round the rim.
 *
 * The spacing is measured along the line on the globe itself, in pt of the globe at rest (its radius at zoom 1), so at rest the dots
 * are DOT pt apart as designed. Coming close spreads them; from SPLIT_FROM a dot comes up between each two, fading in by SPLIT_FULL,
 * so a close globe's lines stay dotted, never sparse, and nothing pops as the pinch passes the threshold.
 *
 *   const spacing = dotSpacing(zoom)        // the step (pt at rest) and how bright the dots that came up between are
 *   const first = firstDot(dotPhase(t), spacing)  // the first dot along a line: how far along it, and its count
 *   dotAlpha(first.k, spacing)             // a dot's brightness by its count (1, or `between` for one in between)
 *
 * Pure worklets: the native canvas runs them on the UI thread, the web on its own frames (./scene walks each line with them).
 */

/** The lines' dots: one every DOT pt of the line on the globe at rest. */
export const DOT = 6;
/** The dots across (pt): a line's, the lines of the page under a finger or pointer, and the pick's own. */
export const LINE_DOT = 2.4;
export const HOVER_DOT = 2.8;
export const KIN_DOT = 3;
/** How fast the dots flow along every line (pt of the globe at rest, per second). */
export const FLOW = 9;
/** From this zoom a dot comes up between each two, whole by SPLIT_FULL. */
export const SPLIT_FROM = 2;
export const SPLIT_FULL = 2.5;

export type DotSpacing = {
  /** The distance between two dots along a line (pt of the globe at rest). */
  step: number;
  /** How bright a dot that came up between two is (0 → 1); 1 where there are none in between. */
  between: number;
};

/** Where the first dot sits along every line (pt at rest) at the ambient clock `t` (s): the clock moves them all on together; 0 holds them still. */
export function dotPhase(t: number): number {
  "worklet";
  if (!(t > 0) || !Number.isFinite(t)) return 0;
  return (t * FLOW) % DOT;
}

/** The spacing at a zoom: DOT apart, and from SPLIT_FROM half that, the dots in between fading in. */
export function dotSpacing(zoom: number): DotSpacing {
  "worklet";
  if (!(zoom >= SPLIT_FROM)) return { step: DOT, between: 1 };
  const k = Math.min(1, (zoom - SPLIT_FROM) / (SPLIT_FULL - SPLIT_FROM));
  return { step: DOT / 2, between: k * k * (3 - 2 * k) };
}

/**
 * The first dot along a line from its start (pt at rest), and its count `k`: counts are kept from a whole dot, so the dots in between
 * are always the odd ones, the same dots at every zoom.
 */
export function firstDot(phase: number, spacing: DotSpacing): { along: number; k: number } {
  "worklet";
  let along = phase - DOT;
  let k = 0;
  while (along < 0) {
    along += spacing.step;
    k += 1;
  }
  return { along, k };
}

/** A dot's brightness by its count: a whole dot's 1, a dot in between's `between`. */
export function dotAlpha(k: number, spacing: DotSpacing): number {
  "worklet";
  return spacing.step < DOT && k % 2 === 1 ? spacing.between : 1;
}

/**
 * Every dot along a line whose pieces are `lengths` long (pt at rest), from its start: the piece each sits on, how far along that piece
 * (0..1), and its brightness, as triples. What ./scene works out as it walks a line, for the tests: it depends on the line alone, never
 * on the camera.
 */
export function dotsAlong(lengths: readonly number[], phase: number, spacing: DotSpacing): number[] {
  const out: number[] = [];
  let { along, k } = firstDot(phase, spacing);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    while (along <= l) {
      out.push(i, l > 0 ? along / l : 0, dotAlpha(k, spacing));
      along += spacing.step;
      k += 1;
    }
    along -= l;
  }
  return out;
}
