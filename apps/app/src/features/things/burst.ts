/**
 * The to-do completion celebration's numbers (a grey square filled with a white check, a
 * small pop, about ten small bits bursting out and falling in about 700 ms, the title greying, the row staying where it is), in our own
 * colour. Plain numbers and worklet-safe maths, so the timing table and the pieces are tested without a screen (./burst.test.ts).
 *
 * Seeded rather than random (the repository refuses Math.random): the same tick bursts the same way for the same seed.
 */

export const BURST = {
  /** The box fills and pops: scale 0.85 to 1.08 to 1 over this long. */
  boxMs: 180,
  popFrom: 0.85,
  popPeak: 1.08,
  /** The check draws itself (its stroke from none of its length to all of it, `duration.quick` on `out`), after the box has started to fill. */
  checkDelayMs: 40,
  checkMs: 150,
  /** The un-tick: the fill goes at once and quietly. */
  untickMs: 120,
  /** Bits of paper: how many, how big (pt), how round. */
  count: 10,
  bitWidth: 3,
  bitHeight: 5,
  bitRadius: 1,
  /** A fan this wide (degrees), open to the top, so nothing is thrown straight down. */
  spreadDeg: 300,
  reachMin: 30,
  reachMax: 70,
  /** How far gravity pulls a bit by the end (pt). */
  fall: 26,
  /** The burst's life, and when its fade begins as a share of it. */
  lifeMs: 700,
  fadeFrom: 0.5,
  /** The title fades to secondary between these two times, and its strike line starts drawing at the first (on `settle`). */
  greyFromMs: 120,
  greyToMs: 320,
  /** A title of two lines: the second line's strike starts this long after the first's (`duration.stagger`). */
  strikeStaggerMs: 40,
  /** A ticked row stays where it was this long, so the person sees what they did, then folds into Done. */
  stayMs: 1200,
  /** Reduce Motion: the box and the title cross-fade, nothing else. */
  calmMs: 150,
} as const;

/** Blue, green, pink, yellow and violet. */
export const BURST_COLORS = ["#4A93D6", "#52C28B", "#E86FA6", "#F5C451", "#8F63C9"] as const;

export type Bit = {
  /** Direction (radians, 0 to the right, negative up) and how far it flies (pt). */
  readonly angle: number;
  readonly reach: number;
  readonly turn: number;
  readonly color: string;
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed from a string (a to-do's id and how many times it has been ticked). */
export function burstSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The bits of one burst: each colour is there (cycled), angles across the fan with a little scatter, each its own reach. */
export function burstBits(seed: number): Bit[] {
  const rnd = mulberry32(seed);
  const spread = (BURST.spreadDeg * Math.PI) / 180;
  // the fan is centred on straight up
  const first = -Math.PI / 2 - spread / 2;
  return Array.from({ length: BURST.count }, (_, i) => {
    const slot = (i + 0.5) / BURST.count;
    return {
      angle: first + spread * Math.min(1, Math.max(0, slot + (rnd() - 0.5) * (0.8 / BURST.count))),
      reach: BURST.reachMin + rnd() * (BURST.reachMax - BURST.reachMin),
      turn: (rnd() - 0.5) * 360,
      color: BURST_COLORS[i % BURST_COLORS.length],
    };
  });
}

/** Where a bit is `p` (0 to 1) of the way through its life: offset from the box's centre (pt), turn (deg) and opacity. */
export function bitAt(bit: Bit, p: number): { x: number; y: number; turn: number; alpha: number } {
  "worklet";
  const t = Math.min(1, Math.max(0, p));
  // out fast, then slower (ease out), while gravity grows with the square of the time
  const out = 1 - (1 - t) * (1 - t) * (1 - t);
  return {
    x: Math.cos(bit.angle) * bit.reach * out,
    y: Math.sin(bit.angle) * bit.reach * out + BURST.fall * t * t,
    turn: bit.turn * t,
    alpha: t < BURST.fadeFrom ? 1 : 1 - (t - BURST.fadeFrom) / (1 - BURST.fadeFrom),
  };
}

/** What plays for a tick: all of it, or under Reduce Motion a cross-fade of the box and title and nothing else. */
export function burstPlan(reduced: boolean): { pop: boolean; confetti: boolean; stayMs: number; fadeMs: number } {
  return reduced ? { pop: false, confetti: false, stayMs: 0, fadeMs: BURST.calmMs } : { pop: true, confetti: true, stayMs: BURST.stayMs, fadeMs: BURST.boxMs };
}
