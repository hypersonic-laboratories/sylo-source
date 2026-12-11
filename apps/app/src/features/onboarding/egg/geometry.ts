/**
 * The egg's shape, in its own frame: origin at the point where it touches the ground, x to the right, y down
 * (so the egg is all negative y, its top at −H). Pure numbers, no drawing: the shell, its speckles and the
 * pieces it breaks into are made once per egg and both renderers draw them (paint.ts).
 *
 * The outline is a classic egg curve: for t in [0, 2π), ny = −cos t (−1 at the top, +1 at the base) and
 * nx = sin t · (1 + SKEW · ny), so it is narrower above its middle and rounder below, the widest point a little
 * under halfway. Every point of a piece is written as (f, ny): a fraction f of the half-width at that height,
 * so a cut drawn at f = ±1 lies exactly on the outline and neighbouring pieces share their edges.
 */

/** The egg's size (pt): about the size of the creature that comes out of it. */
export const EGG_H = 150;
export const EGG_W = 116;
/** How much rounder the base is than the top. */
const SKEW = 0.13;
/** Where the top comes off (ny, −1 top … +1 base): about the upper third. */
export const CAP_LINE = -0.3;
/** The cap's zigzag: teeth across, and how deep each tooth is (ny). */
const CAP_TEETH = 9;
const CAP_TOOTH = 0.075;
/** The lower shell splits into four pieces at these fractions of the half-width (uneven, as shells break). */
const SPLITS = [-1, -0.42, 0.08, 0.55, 1] as const;

/** A small deterministic generator (mulberry32): the same seed gives the same egg on every platform. */
export function rng(seed: number): () => number {
  "worklet";
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A string's 32-bit hash (FNV-1a): an egg's seed from what makes it this egg. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mix numbers into a seed (worklet-safe: cracks are made on the UI thread). */
export function mix(seed: number, a: number, b = 0, c = 0): number {
  "worklet";
  let h = seed >>> 0;
  for (const v of [a, b, c]) {
    h ^= (v | 0) + 0x9e3779b9 + (h << 6) + (h >>> 2);
    h >>>= 0;
  }
  return h;
}

/** The half-width (as a fraction of W/2) at height ny. */
export function halfWidth(ny: number): number {
  "worklet";
  const c = Math.max(-1, Math.min(1, ny));
  return Math.sqrt(Math.max(0, 1 - c * c)) * (1 + SKEW * c);
}

/** (f, ny) to the egg's frame (pt). */
export function toLocal(f: number, ny: number, W = EGG_W, H = EGG_H): [number, number] {
  "worklet";
  const ff = Math.max(-1, Math.min(1, f));
  return [ff * halfWidth(ny) * (W / 2), ((ny - 1) * H) / 2];
}

/** A point in the egg's frame to (nx, ny): nx is x over the half-width at that height (|nx| ≤ 1 is inside). */
export function toEgg(x: number, y: number, W = EGG_W, H = EGG_H): [number, number] {
  "worklet";
  const ny = (2 * y) / H + 1;
  const hw = halfWidth(ny) * (W / 2);
  return [hw > 0.001 ? x / hw : x === 0 ? 0 : Math.sign(x) * 9, ny];
}

/** Whether a point (egg frame) is inside the shell, with a margin (0.9: a tenth of the half-width in from the edge). */
export function inside(x: number, y: number, margin = 1, W = EGG_W, H = EGG_H): boolean {
  "worklet";
  const [nx, ny] = toEgg(x, y, W, H);
  return ny > -margin && ny < margin && Math.abs(nx) <= margin;
}

/** The outline as a closed ring of points (flat x, y), clockwise from the top. */
export function outline(n = 56, W = EGG_W, H = EGG_H): number[] {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const ny = -Math.cos(t);
    const nx = Math.sin(t) * (1 + SKEW * ny);
    pts.push((nx * W) / 2, ((ny - 1) * H) / 2);
  }
  return pts;
}

/** A speckle: centre (egg frame), radii, how dark (0..1), and which of the two inks. */
export type Speckle = { x: number; y: number; rx: number; ry: number; a: number; ink: 0 | 1 };

/** The shell's speckles: a few dozen, denser toward the top (as eggs are), none at the very edge. */
export function speckles(seed: number, count = 26, W = EGG_W, H = EGG_H): Speckle[] {
  const r = rng(mix(seed, 7));
  const out: Speckle[] = [];
  let guard = 0;
  while (out.length < count && guard++ < count * 20) {
    // why the square: more of them toward the top, where the shell is narrower
    const ny = -1 + 1.85 * r() ** 1.35;
    const nx = (r() * 2 - 1) * 0.86;
    if (Math.abs(nx) > 0.86 || ny < -0.9 || ny > 0.85) continue;
    const [x, y] = toLocal(nx, ny, W, H);
    const big = r() < 0.18;
    const rx = big ? 2.4 + r() * 1.6 : 0.8 + r() * 1.3;
    out.push({ x, y, rx, ry: rx * (0.7 + r() * 0.3), a: 0.35 + r() * 0.45, ink: r() < 0.7 ? 0 : 1 });
  }
  return out;
}

/** A piece of shell: its outline (flat x, y, egg frame) and its centroid. Piece 0 is the cap. */
export type ShellPiece = { pts: number[]; cx: number; cy: number; r: number };

/** The cap line's ny at fraction f across (piecewise linear between the teeth). */
export function capAt(f: number): number {
  "worklet";
  const u = ((Math.max(-1, Math.min(1, f)) + 1) / 2) * CAP_TEETH;
  const i = Math.min(CAP_TEETH - 1, Math.floor(u));
  const tooth = (k: number) => (k === 0 || k === CAP_TEETH ? 0 : k % 2 === 0 ? -CAP_TOOTH : CAP_TOOTH);
  const a = tooth(i);
  const b = tooth(i + 1);
  return CAP_LINE + a + (b - a) * (u - i);
}

/** The vertical cut at split k (an interior one): its (f, ny) points from the cap line down to the base. */
function cut(k: number, seed: number): [number, number][] {
  const r = rng(mix(seed, 31, k));
  const f0 = SPLITS[k];
  const steps = 6;
  const top = capAt(f0);
  const pts: [number, number][] = [];
  for (let j = 0; j <= steps; j++) {
    const ny = top + ((1 - top) * j) / steps;
    // why alternate: a crack zigzags; zero at both ends so it meets the cap line and the base exactly
    const jit = j === 0 || j === steps ? 0 : (j % 2 ? 1 : -1) * (0.06 + r() * 0.07);
    pts.push([f0 + jit, ny]);
  }
  return pts;
}

/** The pieces the shell breaks into: the cap, then the lower shell left to right. */
export function shellPieces(seed: number, W = EGG_W, H = EGG_H): ShellPiece[] {
  const local = (fy: [number, number][]) => fy.flatMap(([f, ny]) => toLocal(f, ny, W, H));
  const pieces: [number, number][][] = [];

  // the cap: down the right side of the outline to the cap line, back across the teeth, up the left
  const cap: [number, number][] = [];
  const steps = 10;
  const right = capAt(1);
  for (let j = 0; j <= steps; j++) cap.push([1, -1 + ((right + 1) * j) / steps]);
  for (let k = CAP_TEETH - 1; k >= 1; k--) {
    const f = -1 + (2 * k) / CAP_TEETH;
    cap.push([f, capAt(f)]);
  }
  const left = capAt(-1);
  for (let j = steps; j >= 1; j--) cap.push([-1, -1 + ((left + 1) * j) / steps]);
  pieces.push(cap);

  const cuts = SPLITS.map((_, k) => (k === 0 || k === SPLITS.length - 1 ? null : cut(k, seed)));
  for (let k = 0; k < SPLITS.length - 1; k++) {
    const f0 = SPLITS[k];
    const f1 = SPLITS[k + 1];
    const pts: [number, number][] = [];
    // across the top, along the cap line's teeth
    pts.push([f0, capAt(f0)]);
    for (let i = 1; i < CAP_TEETH; i++) {
      const f = -1 + (2 * i) / CAP_TEETH;
      if (f > f0 && f < f1) pts.push([f, capAt(f)]);
    }
    // down the right edge: the outline, or a cut
    const rightCut = cuts[k + 1];
    if (rightCut) pts.push(...rightCut);
    else for (let j = 0; j <= 8; j++) pts.push([1, capAt(1) + ((1 - capAt(1)) * j) / 8]);
    // up the left edge
    const leftCut = cuts[k];
    if (leftCut) pts.push(...[...leftCut].reverse().slice(1));
    else for (let j = 8; j >= 1; j--) pts.push([-1, capAt(-1) + ((1 - capAt(-1)) * j) / 8]);
    pieces.push(pts);
  }

  return pieces.map((fy) => {
    const pts = local(fy);
    let cx = 0;
    let cy = 0;
    const n = pts.length / 2;
    for (let i = 0; i < pts.length; i += 2) {
      cx += pts[i] / n;
      cy += pts[i + 1] / n;
    }
    let r = 0;
    for (let i = 0; i < pts.length; i += 2) r = Math.max(r, Math.hypot(pts[i] - cx, pts[i + 1] - cy));
    return { pts, cx, cy, r };
  });
}

/** Everything static about one egg, made once. */
export type EggGeo = { outline: number[]; speckles: Speckle[]; pieces: ShellPiece[]; W: number; H: number };

export function eggGeo(seed: number, W = EGG_W, H = EGG_H): EggGeo {
  return { outline: outline(56, W, H), speckles: speckles(seed, 26, W, H), pieces: shellPieces(seed, W, H), W, H };
}
