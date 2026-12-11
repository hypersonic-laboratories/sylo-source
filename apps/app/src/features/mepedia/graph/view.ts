/**
 * The graph's camera: pan and zoom over the world the simulation lays out, and the fit that keeps a growing graph in frame. Plain numbers;
 * a worklet on the UI thread reads them each frame.
 *
 *   screen x = w / 2 + tx + k * world x
 */
import type { Sim } from "./force";
import { extent } from "./force";

export type Cam = { tx: number; ty: number; k: number };
export type Box = { x0: number; y0: number; x1: number; y1: number };

export const K_MIN = 0.2;
export const K_MAX = 3.2;
/** Room kept round the graph when it fits (pt): the names hang under the outer discs. */
export const PAD = 34;
/** How much of a facts graph the fit holds, as a multiple of its rms radius (./force `extent`). */
export const FACTS_SPREAD = 1.9;
/** Room kept round a facts graph (pt): it hangs few names, so it can come closer to the edge than the pages do. */
export const FACTS_PAD = 14;

export function clampK(k: number): number {
  "worklet";
  return Math.max(K_MIN, Math.min(K_MAX, k));
}

/** The camera that holds `box` in a stage of w × h (never closer than life-size 1.6: a graph of two pages is not blown up). */
export function fitOf(box: Box, w: number, h: number, out: Cam, pad: number = PAD): void {
  "worklet";
  const bw = Math.max(40, box.x1 - box.x0);
  const bh = Math.max(40, box.y1 - box.y0);
  const k = clampK(Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh, 1.6));
  out.k = k;
  out.tx = -k * ((box.x0 + box.x1) / 2);
  out.ty = -k * ((box.y0 + box.y1) / 2);
}

/** The camera moves toward its target, a fraction of the way that does not depend on the frame rate. */
export function ease(cam: Cam, to: Cam, dt: number, rate = 3.5): void {
  "worklet";
  const f = 1 - Math.exp(-Math.max(0, dt) * rate);
  cam.k += (to.k - cam.k) * f;
  cam.tx += (to.tx - cam.tx) * f;
  cam.ty += (to.ty - cam.ty) * f;
}

/** The fit for the nodes in play now. */
export function fitSim(sim: Sim, w: number, h: number, out: Cam): void {
  "worklet";
  const box: Box = { x0: 0, y0: 0, x1: 0, y1: 0 };
  // a graph of facts is a ball with a loose halo of single discs: the fit holds the ball (the halo may graze the edge), so it fills its card
  const facts = sim.fine.length > 0;
  extent(sim, box, facts ? FACTS_SPREAD : 2.6);
  fitOf(box, w, h, out, facts ? FACTS_PAD : PAD);
}
