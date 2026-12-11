/**
 * Cracks: each one grows from where the shell was struck, as branching zigzag lines drawn on the shell (never a
 * canned image). Deterministic: the same egg struck at the same place at the same stage cracks the same way on
 * every platform, and a different place cracks differently. Made on the UI thread (a worklet) the moment a tap
 * or a hold reaches a new stage.
 *
 * A crack is a few polylines in the egg's frame (geometry.ts): two arms running away from the point in roughly
 * opposite directions, mostly around the egg rather than up it (as shells crack), each a handful of zigzag steps,
 * and a branch off the longer arm. Later stages crack longer. Every point stays inside the shell.
 */
import { EGG_H, EGG_W, inside, mix, rng } from "./geometry";

/** One crack: its lines (flat x, y, egg frame), each with its total length, and when it was made (s). */
export type Crack = { lines: number[][]; lens: number[]; born: number };

/** How fine the place is told apart (pt): taps within this land on the same crack. */
const GRID = 4;

/** Move a point that is outside the shell (a tap on the hit area's margin) in toward the middle until it's on it. */
export function ontoShell(x: number, y: number, W = EGG_W, H = EGG_H): [number, number] {
  "worklet";
  const cy = -H * 0.45;
  let px = x;
  let py = y;
  for (let i = 0; i < 24 && !inside(px, py, 0.82, W, H); i++) {
    px += (0 - px) * 0.12;
    py += (cy - py) * 0.12;
  }
  return [px, py];
}

function polyLength(pts: number[]): number {
  "worklet";
  let len = 0;
  for (let i = 2; i < pts.length; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return len;
}

/** One arm: zigzag steps from (x, y) heading `dir` (rad), stopping at the shell's edge. */
function arm(r: () => number, x: number, y: number, dir: number, length: number, steps: number, W: number, H: number): number[] {
  "worklet";
  const pts = [x, y];
  const step = length / steps;
  let heading = dir;
  let px = x;
  let py = y;
  for (let i = 0; i < steps; i++) {
    // why alternate sides: a crack zigzags; the size of each turn varies so no two look stamped
    heading += (i % 2 === 0 ? 1 : -1) * (0.32 + r() * 0.42);
    const s = step * (0.75 + r() * 0.5);
    const nx = px + Math.cos(heading) * s;
    const ny = py + Math.sin(heading) * s;
    if (!inside(nx, ny, 0.93, W, H)) break;
    pts.push(nx, ny);
    px = nx;
    py = ny;
    // pull the heading back toward the arm's direction, so it wanders but travels
    heading += (dir - heading) * 0.35;
  }
  return pts;
}

/**
 * The crack made at (x, y) (egg frame) at `stage` (1, 2, …) on the egg seeded `seed`. `born` is carried through
 * for the renderer's growth.
 */
export function makeCrack(seed: number, x: number, y: number, stage: number, born = 0, W = EGG_W, H = EGG_H): Crack {
  "worklet";
  const [ox, oy] = ontoShell(x, y, W, H);
  const r = rng(mix(seed, Math.round(ox / GRID), Math.round(oy / GRID), stage));
  // mostly around the egg: within ±32° of horizontal, either way
  const dir = (r() - 0.5) * 1.1 + (r() < 0.5 ? 0 : Math.PI);
  const length = H * (0.17 + 0.035 * Math.min(stage, 5));
  const main = arm(r, ox, oy, dir, length, 4 + Math.floor(r() * 3), W, H);
  const back = arm(r, ox, oy, dir + Math.PI + (r() - 0.5) * 0.7, length * (0.5 + r() * 0.25), 3 + Math.floor(r() * 2), W, H);
  const lines = [main, back];
  // a branch off the main arm, from one of its middle points
  const joints = main.length / 2;
  if (joints >= 3) {
    const j = 1 + Math.floor(r() * (joints - 2));
    const side = r() < 0.5 ? -1 : 1;
    const branch = arm(r, main[j * 2], main[j * 2 + 1], dir + side * (0.75 + r() * 0.45), length * 0.45, 2 + Math.floor(r() * 2), W, H);
    if (branch.length >= 4) lines.push(branch);
  }
  const kept = lines.filter((l) => l.length >= 4);
  return { lines: kept, lens: kept.map(polyLength), born };
}

/**
 * The first `k` (0..1) of a polyline by length, as points (flat): what a growing crack shows at that moment.
 */
export function partial(pts: number[], total: number, k: number): number[] {
  "worklet";
  if (k >= 1) return pts;
  const want = total * Math.max(0, k);
  const out = [pts[0], pts[1]];
  let got = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const seg = Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    if (got + seg >= want) {
      const u = seg > 0 ? (want - got) / seg : 0;
      out.push(pts[i - 2] + (pts[i] - pts[i - 2]) * u, pts[i - 1] + (pts[i + 1] - pts[i - 1]) * u);
      return out;
    }
    out.push(pts[i], pts[i + 1]);
    got += seg;
  }
  return out;
}
