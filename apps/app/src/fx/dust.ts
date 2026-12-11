/**
 * Dust's physics: a forgotten line coming apart into the specks of its own ink (./Dissolve.native.tsx draws it with Skia). Plain numbers,
 * worklet-safe, tested without a screen (./dust.test.ts).
 *
 *   const specks = dustFromInk(rgba, widthPx, heightPx, pxPerPt, seed)   // the inked cells of a snapshot, a speck each
 *   speckAt(specks[i], t)                                               // where a speck is at t (0..1 of DUST_MS): centre (pt), scale, alpha
 *
 * - Each speck is a small square cut from the snapshot itself, so the words come apart in their own colour, weight and anti-aliasing.
 * - It goes the way the fill went: the line comes apart from its leading edge, a little ragged, each speck lifting up and away, a touch
 *   faster as it goes (a breath of air, not an explosion), shrinking and fading. Until its moment a speck sits exactly where its ink was,
 *   so the line reads whole until it starts to go.
 * - Seeded (./confetti-physics' mulberry32) rather than random: the repository refuses Math.random, and a seeded dissolve is the same in every screenshot.
 */
import { mulberry32 } from "./confetti-physics";

/** How long a line takes to come apart. */
export const DUST_MS = 1100;
/** At most this many specks: a long fact gets coarser specks rather than more of them (each is one sprite a frame). */
export const DUST_MAX = 900;
/** The finest speck (pt). */
const CELL_PT = 2.5;
/** A cell is ink when any of its pixels is at least this opaque (of 255): the faintest anti-aliasing stays behind. */
const INK = 40;
/** The starts spread over this much of the time, from the leading edge; each speck then takes the rest. */
const SPREAD = 0.45;
const LIFE = 1 - SPREAD;

export type Speck = {
  /** The cell in the snapshot (px). */
  readonly sx: number;
  readonly sy: number;
  readonly size: number;
  /** Its centre where it was drawn (pt, the snapshot's own space). */
  readonly x: number;
  readonly y: number;
  /** When it starts to go (0..SPREAD of the whole). */
  readonly delay: number;
  /** How far it drifts over its life (pt); negative y is up. */
  readonly dx: number;
  readonly dy: number;
  /** How far it turns over its life (rad), and the phase of its sway. */
  readonly turn: number;
  readonly sway: number;
};

export type SpeckState = { x: number; y: number; scale: number; turn: number; alpha: number };

/** The inked cells of a snapshot (RGBA, row-major, `w` × `h` px at `scale` px per pt), as specks, at most `max`. */
export function dustFromInk(rgba: ArrayLike<number>, w: number, h: number, scale: number, seed = 1, max = DUST_MAX): Speck[] {
  if (w <= 0 || h <= 0 || scale <= 0) return [];
  let cell = Math.max(1, Math.round(CELL_PT * scale));
  for (;;) {
    const cells = inkedCells(rgba, w, h, cell);
    if (cells.length <= max || cell >= Math.max(w, h)) return specks(cells, cell, w, scale, seed);
    // coarser by enough to land under the cap in one more step: the count goes as the square of the cell
    cell = Math.ceil(cell * Math.max(1.15, Math.sqrt(cells.length / max)));
  }
}

function inkedCells(rgba: ArrayLike<number>, w: number, h: number, cell: number): [number, number][] {
  const out: [number, number][] = [];
  for (let y0 = 0; y0 < h; y0 += cell) {
    for (let x0 = 0; x0 < w; x0 += cell) {
      let ink = false;
      for (let y = y0; y < Math.min(h, y0 + cell) && !ink; y++) {
        for (let x = x0; x < Math.min(w, x0 + cell); x++) {
          if ((rgba[(y * w + x) * 4 + 3] ?? 0) >= INK) {
            ink = true;
            break;
          }
        }
      }
      if (ink) out.push([x0, y0]);
    }
  }
  return out;
}

function specks(cells: [number, number][], cell: number, w: number, scale: number, seed: number): Speck[] {
  const rnd = mulberry32(seed);
  return cells.map(([sx, sy]) => {
    const x = (sx + cell / 2) / scale;
    const y = (sy + cell / 2) / scale;
    // the leading edge goes first, ragged by a fifth of the spread so the line never wipes off in a straight edge
    const along = sx / Math.max(1, w);
    const delay = Math.min(SPREAD, SPREAD * (0.8 * along + 0.2 * rnd()));
    return {
      sx,
      sy,
      size: cell,
      x,
      y,
      delay,
      dx: 20 + 50 * rnd(),
      dy: -(14 + 50 * rnd()),
      turn: (rnd() - 0.5) * 2.4,
      sway: rnd() * Math.PI * 2,
    };
  });
}

/** A speck at `t` (0..1 of the whole dissolve). */
export function speckAt(s: Speck, t: number): SpeckState {
  "worklet";
  const raw = (t - s.delay) / LIFE;
  const k = raw < 0 ? 0 : raw > 1 ? 1 : raw;
  // a breath of air: it eases off its place and picks up as it goes
  const go = k * k;
  return {
    x: s.x + s.dx * go + Math.sin(s.sway + k * Math.PI * 2) * 1.5 * k,
    y: s.y + s.dy * go,
    scale: 1 - 0.55 * k,
    turn: s.turn * k,
    alpha: k >= 1 ? 0 : 1 - k * k * (3 - 2 * k),
  };
}

/** A seed from the words, so the same fact always comes apart the same way. */
export function dustSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
