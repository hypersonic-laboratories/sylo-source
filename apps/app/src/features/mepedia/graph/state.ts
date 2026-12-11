/**
 * Everything one graph keeps between frames, and the frame itself, shared by both renderers: the simulation, the camera and what is
 * picked. The native renderer holds a `GrowState` in the UI runtime and calls these from its frame callback and its hands; the web calls
 * them from requestAnimationFrame and its pointer. Nothing here knows Skia, React or a canvas.
 *
 *   const state = makeState();
 *   loadInto(state, load);               // pages and connections the JS side sends (./feed)
 *   const b = tick(state, dt);           // a frame: null when nothing changed (keep the last picture), else what to paint
 */
import { type Batches, batchesOf } from "./batches";
import { advance, applyLoad, grabNode, type Load, makeSim, moveGrab, nearest, nowMs, releaseGrab, type Sim, settleSlice, snapTarget } from "./force";
import { type Cam, clampK, ease, fitSim } from "./view";

export type GrowState = {
  sim: Sim;
  /** The camera now, where it is going, and whether it follows the graph's fit (until a hand moves it). */
  cam: Cam;
  goal: Cam;
  auto: boolean;
  /** The first fit after a load is not eased. */
  snap: boolean;
  sel: number;
  paused: boolean;
  reduced: boolean;
  w: number;
  h: number;
  /** Something other than the simulation changed (a hand, a pick, the size): draw once more. */
  dirty: boolean;
  /** The neighbour the held node last snapped to (-1 for none): a haptic tick fires when it changes to a new one. */
  snapped: number;
  /** The simulation's `rev` at the last draw, and the frames until the next fit. */
  drawn: number;
  refit: number;
  /** Where the time goes (ms summed over `frames` frames, `draws` of which drew): the simulation, the batches, the painting. For the rigs. */
  perf: { frames: number; draws: number; sim: number; batch: number; paint: number; since: number };
};

export function makeState(): GrowState {
  "worklet";
  return {
    sim: makeSim(),
    cam: { tx: 0, ty: 0, k: 1 },
    goal: { tx: 0, ty: 0, k: 1 },
    auto: true,
    snap: true,
    sel: -1,
    paused: false,
    reduced: false,
    w: 0,
    h: 0,
    dirty: true,
    snapped: -1,
    drawn: -1,
    refit: 0,
    perf: { frames: 0, draws: 0, sim: 0, batch: 0, paint: 0, since: 0 },
  };
}

export function loadInto(s: GrowState, load: Load): void {
  "worklet";
  applyLoad(s.sim, load);
  s.reduced = load.reduced;
  if (load.reset) {
    s.auto = true;
    s.snap = true;
    s.sel = -1;
  }
  s.dirty = true;
}

export function resize(s: GrowState, w: number, h: number): void {
  "worklet";
  if (s.w === w && s.h === h) return;
  s.w = w;
  s.h = h;
  s.snap = true;
  s.dirty = true;
}

export function pick(s: GrowState, i: number): void {
  "worklet";
  if (s.sel === i) return;
  s.sel = i;
  s.dirty = true;
}

export function pause(s: GrowState, paused: boolean): void {
  "worklet";
  s.paused = paused;
}

/** A hand moved the view: it stays where it was put until it is brought back. */
export function pan(s: GrowState, dx: number, dy: number): void {
  "worklet";
  s.auto = false;
  s.cam.tx += dx;
  s.cam.ty += dy;
  s.goal.tx = s.cam.tx;
  s.goal.ty = s.cam.ty;
  s.goal.k = s.cam.k;
  s.dirty = true;
}

/** Zoom by `factor` about the screen point (fx, fy), so the point under the fingers stays under them. */
export function zoomAt(s: GrowState, factor: number, fx: number, fy: number): void {
  "worklet";
  s.auto = false;
  const k = clampK(s.cam.k * factor);
  const f = k / s.cam.k;
  const cx = s.w / 2;
  const cy = s.h / 2;
  s.cam.tx = fx - cx - (fx - cx - s.cam.tx) * f;
  s.cam.ty = fy - cy - (fy - cy - s.cam.ty) * f;
  s.cam.k = k;
  s.goal.tx = s.cam.tx;
  s.goal.ty = s.cam.ty;
  s.goal.k = k;
  s.dirty = true;
}

/** Back to the fit. */
export function resetView(s: GrowState): void {
  "worklet";
  s.auto = true;
  s.refit = 0;
  s.dirty = true;
}

/** The page under a stage point, or -1. */
export function hit(s: GrowState, x: number, y: number, reach: number): number {
  "worklet";
  const k = s.cam.k;
  return nearest(s.sim, (x - s.w / 2 - s.cam.tx) / k, (y - s.h / 2 - s.cam.ty) / k, reach / k);
}

/** How close (pt of gap, in the world) the held node comes to a node it is connected to before it counts as snapped. */
export const SNAP_REACH = 7;

/** The screen point (x, y) as a world point. */
function toWorld(s: GrowState, x: number, y: number): { x: number; y: number } {
  "worklet";
  const k = s.cam.k;
  return { x: (x - s.w / 2 - s.cam.tx) / k, y: (y - s.h / 2 - s.cam.ty) / k };
}

/**
 * A hand takes the node under (x, y) within `reach` (screen pt). Returns the node, or -1 where there is none (and nothing is held). The
 * camera stays where it is while a node is held: a held node never also moves the view.
 */
export function grabAt(s: GrowState, x: number, y: number, reach: number): number {
  "worklet";
  const i = hit(s, x, y, reach);
  if (i < 0) return -1;
  // the node stays under the finger where it was touched, not jumped to the finger's centre
  grabNode(s.sim, i, s.sim.x[i], s.sim.y[i]);
  s.auto = false;
  s.goal.tx = s.cam.tx;
  s.goal.ty = s.cam.ty;
  s.goal.k = s.cam.k;
  s.snapped = -1;
  s.dirty = true;
  return i;
}

/** The held node's grip offset is kept by `dragBy`; this puts it at a screen point (used by tests and the web's pointer). */
export function dragTo(s: GrowState, x: number, y: number): boolean {
  "worklet";
  if (s.sim.grab < 0) return false;
  const w = toWorld(s, x, y);
  moveGrab(s.sim, w.x, w.y);
  s.dirty = true;
  const t = snapTarget(s.sim, SNAP_REACH);
  const fresh = t >= 0 && t !== s.snapped;
  s.snapped = t;
  return fresh;
}

/** The hand moved by (dx, dy) screen pt: the held node moves by the same, in the world. Returns whether it just snapped to a neighbour. */
export function dragBy(s: GrowState, dx: number, dy: number): boolean {
  "worklet";
  const g = s.sim.grab;
  if (g < 0) return false;
  const k = s.cam.k;
  moveGrab(s.sim, s.sim.grabX + dx / k, s.sim.grabY + dy / k);
  s.dirty = true;
  const t = snapTarget(s.sim, SNAP_REACH);
  const fresh = t >= 0 && t !== s.snapped;
  s.snapped = t;
  return fresh;
}

/** The hand let go, with its velocity (screen pt per s): the node settles back among the rest. */
export function letGo(s: GrowState, vx = 0, vy = 0): boolean {
  "worklet";
  if (s.sim.grab < 0) return false;
  const k = s.cam.k;
  // a throw is a step's worth of the hand's speed, a frame in sixty
  releaseGrab(s.sim, vx / k / 60, vy / k / 60);
  s.snapped = -1;
  s.dirty = true;
  return true;
}

/** Whether a node is held now. */
export function holding(s: GrowState): boolean {
  "worklet";
  return s.sim.grab >= 0;
}

/** Frames between fits: the extent is a pass over every node. */
const REFIT = 8;

/**
 * A frame. `dt` is the time it moves the graph by (a slow frame is capped by the caller, so nothing leaps); `real` is the time that really passed,
 * which the layout cools in (./force `step`).
 */
export function tick(s: GrowState, dt: number, real = dt): Batches | null {
  "worklet";
  if (s.w <= 0 || s.h <= 0) return null;
  const sim = s.sim;
  if (sim.settling) {
    // reduced motion: the final layout is worked out first, a slice of a frame at a time, and nothing is drawn meanwhile
    settleSlice(sim, 8, 6);
    s.dirty = true;
    return null;
  }
  let changed = false;
  const t0 = nowMs();
  if (!s.paused) changed = advance(sim, dt, real);
  if (s.auto) {
    s.refit -= 1;
    if (s.refit <= 0 || s.snap) {
      s.refit = REFIT;
      fitSim(sim, s.w, s.h, s.goal);
    }
    if (s.snap) {
      s.cam.tx = s.goal.tx;
      s.cam.ty = s.goal.ty;
      s.cam.k = s.goal.k;
      s.snap = false;
      changed = true;
    } else {
      const ox = s.cam.tx;
      const oy = s.cam.ty;
      const ok = s.cam.k;
      ease(s.cam, s.goal, dt);
      if (Math.abs(s.cam.tx - ox) > 0.01 || Math.abs(s.cam.ty - oy) > 0.01 || Math.abs(s.cam.k - ok) > 0.0001) changed = true;
    }
  }
  const t1 = nowMs();
  s.perf.frames++;
  s.perf.sim += t1 - t0;
  if (!changed && !s.dirty && s.drawn === sim.rev) return null;
  s.dirty = false;
  s.drawn = sim.rev;
  const b = batchesOf(sim, s.cam, s.w, s.h, s.sel, s.reduced);
  s.perf.draws++;
  s.perf.batch += nowMs() - t1;
  return b;
}
