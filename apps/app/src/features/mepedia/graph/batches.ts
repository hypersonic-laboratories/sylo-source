/**
 * What one frame of the graph draws, as plain batches both renderers paint: Skia on the UI thread (GrowGraph.native) and a 2D canvas
 * (GrowGraph.web). Edges come in a few alpha bands (a band is one stroke), discs by kind and size (one point-batch each), and only the pages
 * that are being born, the picked one and the names are drawn one by one.
 *
 *   const b = batchesOf(sim, view, { sel, reduced });
 *
 * All screen coordinates (pt), numbers only.
 */
import type { Sim } from "./force";
import { ANIMATE } from "./force";
import type { Cam } from "./view";

/** Alpha of the three bands of edges (by the weight of what they join), and how much of that a dimmed edge keeps. */
export const BAND_ALPHA = [0.2, 0.3, 0.46] as const;

/** Disc sizes: the radius of each bucket (pt). */
export const BUCKETS = [3.4, 4.8, 6.4, 8] as const;

export const KINDS = 10;

/** How a page beside the picked one steps back (its opacity), and the edges with it. */
export const STEP_BACK = 0.3;

const EDGE_STEP_BACK = 0.3;

/** Fine names (a fact's) begin to show at this zoom, are full at `FINE_FULL`, and at most this many are drawn at once. */
export const FINE_K = 1.15;
export const FINE_FULL = 1.5;
export const FINE_MAX = 40;
/** A fine name keeps this much clear round it (pt each side), so a crowd of them still reads as separate lines. */
export const FINE_PAD = 8;
/** Where facts are drawn the page names are few and keep this much clear round them, so the ball's names read as separate lines and never stack. */
export const NAME_PAD = 9;

/** A graph of facts is a dense ball: how many page names it carries at once, by the stage's area (a phone's card holds about eight, a full screen more). */
export function namesFor(w: number, h: number): number {
  "worklet";
  return Math.max(4, Math.min(16, Math.round((w * h) / 15000)));
}

export type Label = { x: number; y: number; w: number; text: string; a: number; strong: boolean };

export type Batches = {
  /** Three bands of edges, x0 y0 x1 y1 each. */
  bands: number[][];
  /** The picked page's own edges. */
  lit: number[];
  /** Edges drawing themselves on: x0 y0 x1 y1 alpha. */
  drawing: number[];
  /** Discs by kind × bucket: x y each. */
  discs: number[][];
  /** Discs that are lit (the picked page's neighbours) while a page is picked, same indexing. */
  litDiscs: number[][];
  /** Pages being born, one by one: x y r kind scale alpha. */
  births: number[];
  /** The centre: x y r, or null. */
  centre: number[] | null;
  /** The picked page: x y r kind, or null. */
  picked: number[] | null;
  labels: Label[];
  /** Whether a page is picked (everything else steps back). */
  stepped: boolean;
  /** The discs' size at this zoom (× their bucket's radius). */
  rScale: number;
};

/** A spring that overshoots a little and settles: a page's scale as it is born (age in s). */
export function birthScale(age: number): number {
  "worklet";
  if (age <= 0) return 0;
  const w = 16.5;
  const z = 0.55;
  const wd = w * Math.sqrt(1 - z * z);
  const e = Math.exp(-z * w * age);
  return 1 - e * (Math.cos(wd * age) + ((z * w) / wd) * Math.sin(wd * age));
}

function clamp01(v: number): number {
  "worklet";
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Discs grow a little with the zoom, not as much as the graph does. */
export function scaleOf(k: number): number {
  "worklet";
  return Math.max(0.7, Math.min(1.6, 0.55 + k * 0.45));
}

function bucketOf(r: number): number {
  "worklet";
  return r < 4.1 ? 0 : r < 5.6 ? 1 : r < 7.2 ? 2 : 3;
}

/** One name under its page, if the page is in and the name has room (a name never lands on another). */
function placeLabel(
  sim: Sim,
  cam: Cam,
  w: number,
  h: number,
  i: number,
  o: { text: string; w: number },
  strong: boolean,
  reduced: boolean,
  out: Label[],
  placed: number[],
  fade = 1,
  pad = 2,
): boolean {
  "worklet";
  if (i < 0 || i >= sim.active || sim.seenT[i] > sim.clock) return false;
  const k = cam.k;
  const px = w / 2 + cam.tx + sim.x[i] * k;
  const py = h / 2 + cam.ty + sim.y[i] * k + sim.r[i] * scaleOf(k) + 12;
  const tw = o.w;
  if (px < -tw || px > w + tw || py < 0 || py > h + 14) return false;
  // a name never runs past the edge of the stage: it slides in, under its page but no longer centred on it
  const lx = Math.max(tw / 2 + 4, Math.min(w - tw / 2 - 4, px));
  const x0 = lx - tw / 2 - pad;
  const x1 = lx + tw / 2 + pad;
  const y0 = py - 11 - (pad - 2) / 2;
  const y1 = py + 3 + (pad - 2) / 2;
  for (let j = 0; j < placed.length; j += 4) if (x0 < placed[j + 2] && x1 > placed[j] && y0 < placed[j + 3] && y1 > placed[j + 1]) return false;
  placed.push(x0, y0, x1, y1);
  const age = sim.clock - sim.seenT[i];
  out.push({ x: lx, y: py, w: tw, text: o.text, a: (reduced ? 1 : clamp01((age - 0.2) / 0.3)) * fade, strong });
  return true;
}

export function batchesOf(sim: Sim, cam: Cam, w: number, h: number, sel: number, reduced: boolean): Batches {
  "worklet";
  const n = sim.active;
  const k = cam.k;
  const ox = w / 2 + cam.tx;
  const oy = h / 2 + cam.ty;
  const { x, y, r, seenT, ea, eb, eAt, kind } = sim;
  const t = sim.clock;
  const bands: number[][] = [[], [], []];
  const lit: number[] = [];
  const drawing: number[] = [];
  const discs: number[][] = [];
  const litDiscs: number[][] = [];
  for (let i = 0; i < KINDS * 4; i++) {
    discs.push([]);
    litDiscs.push([]);
  }
  const births: number[] = [];
  let centre: number[] | null = null;
  let picked: number[] | null = null;
  const stepped = sel >= 0 && sel < n;
  // the picked page's neighbours
  let near: Uint8Array | null = null;
  if (stepped) {
    near = new Uint8Array(n);
    for (let e = 0; e < sim.m; e++) {
      const a = ea[e];
      const b = eb[e];
      if (a >= n || b >= n) continue;
      if (a === sel) near[b] = 1;
      else if (b === sel) near[a] = 1;
    }
    near[sel] = 1;
  }
  const margin = 24;
  // edges
  for (let e = 0; e < sim.m; e++) {
    const a = ea[e];
    const b = eb[e];
    if (a >= n || b >= n) continue;
    const sa = seenT[a];
    const sb = seenT[b];
    if (sa > t || sb > t) continue;
    const at = Math.max(eAt[e] < 0 ? 0 : eAt[e], sa, sb) + 0.08;
    const p = reduced ? (t >= at ? 1 : 0) : clamp01((t - at) / 0.5);
    if (p <= 0) continue;
    let x0 = ox + x[a] * k;
    let y0 = oy + y[a] * k;
    let x1 = ox + x[b] * k;
    let y1 = oy + y[b] * k;
    if ((x0 < -margin && x1 < -margin) || (x0 > w + margin && x1 > w + margin) || (y0 < -margin && y1 < -margin) || (y0 > h + margin && y1 > h + margin))
      continue;
    const wt = Math.max(sim.w[a], sim.w[b]);
    const band = wt < 0.35 ? 0 : wt < 0.7 ? 1 : 2;
    if (p < 1) {
      // from the older end to the newer, by an ease-out
      if (sa > sb) {
        const tx = x0;
        const ty = y0;
        x0 = x1;
        y0 = y1;
        x1 = tx;
        y1 = ty;
      }
      const q = 1 - (1 - p) * (1 - p) * (1 - p);
      drawing.push(x0, y0, x0 + (x1 - x0) * q, y0 + (y1 - y0) * q, BAND_ALPHA[band] * (stepped ? EDGE_STEP_BACK : 1) + 0.1 * (1 - p));
      continue;
    }
    if (stepped && (a === sel || b === sel)) lit.push(x0, y0, x1, y1);
    else bands[band].push(x0, y0, x1, y1);
  }
  // discs
  for (let i = 0; i < n; i++) {
    const seen = seenT[i];
    if (seen > t) continue;
    const px = ox + x[i] * k;
    const py = oy + y[i] * k;
    const rr = r[i];
    if (px < -margin || px > w + margin || py < -margin || py > h + margin) continue;
    if (i === 0 && sim.pin) {
      centre = [px, py, rr * scaleOf(k)];
      continue;
    }
    const age = t - seen;
    const rk = rr * scaleOf(k);
    if (i === sel) {
      picked = [px, py, rk, kind[i]];
      continue;
    }
    if (age < ANIMATE * 0.6) {
      const s = reduced ? 1 : birthScale(age);
      const a = reduced ? clamp01(age / 0.3) : clamp01(age / 0.16);
      births.push(px, py, rk, kind[i], s, a);
      continue;
    }
    const bucket = bucketOf(rr);
    const into = near !== null && near[i] === 1 ? litDiscs : discs;
    into[kind[i] * 4 + bucket].push(px, py);
  }
  // names: the picked page's first, then the centre, then the rest as the simulation was told (heaviest first), none over another
  const labels: Label[] = [];
  const placed: number[] = [];
  const order = sim.labels;
  // where facts are drawn, only the names that matter most (more as the person zooms in): the list is heaviest first, the centre at its head
  const room = sim.fine.length > 0 ? Math.round(namesFor(w, h) * Math.max(1, k) ** 2) : order.length;
  if (stepped) {
    for (let l = 0; l < order.length; l++) if (order[l].i === sel) placeLabel(sim, cam, w, h, sel, order[l], true, reduced, labels, placed);
  }
  for (let l = 0; l < order.length; l++) {
    const o = order[l];
    if (o.i === sel) continue;
    if (stepped && near !== null && (o.i >= n || near[o.i] !== 1)) continue;
    if (labels.length >= room) break;
    placeLabel(sim, cam, w, h, o.i, o, o.i === 0 && sim.pin, reduced, labels, placed, 1, sim.fine.length > 0 ? NAME_PAD : 2);
  }
  // fine names (a fact's): once zoomed in far enough, newest first, each only where it has room, and at most a few dozen
  if (k >= FINE_K && sim.fine.length > 0) {
    const fade = reduced ? 1 : clamp01((k - FINE_K) / (FINE_FULL - FINE_K));
    let drawn = 0;
    for (let l = 0; l < sim.fine.length && drawn < FINE_MAX; l++) {
      const o = sim.fine[l];
      if (o.i === sel || o.i >= n) continue;
      if (stepped && near !== null && near[o.i] !== 1) continue;
      if (placeLabel(sim, cam, w, h, o.i, o, false, reduced, labels, placed, fade, FINE_PAD)) drawn++;
    }
  }
  return { bands, lit, drawing, discs, litDiscs, births, centre, picked, labels, stepped, rScale: scaleOf(k) };
}
