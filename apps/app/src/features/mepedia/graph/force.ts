/**
 * The growing graph's layout: a force simulation in plain typed arrays, one step per frame, that nodes are added to while it runs.
 * Pure and worklet-safe (every function says "worklet": the native renderer runs the whole thing on the UI thread, where the JS thread
 * only ever sends it a `Load`; the web runs the same functions in a requestAnimationFrame loop).
 *
 *   const sim = makeSim();
 *   applyLoad(sim, load);            // add pages and connections (./feed makes the load from the pages)
 *   advance(sim, dt);                // each frame: the clock, births, one step of the forces
 *
 * The forces, as d3-force has them, scaled by a cooling `alpha`:
 *   - repulsion between nearby nodes only (a hashed grid, a cut-off at `REACH`): a step is O(n), not O(n²);
 *   - a spring on each connection, weaker on the ones that end at a hub (so a page that touches everything does not pull all of them in);
 *   - a weak pull to the middle, and the centre page pinned there.
 * A new node is born next to a page it is connected to, so the graph grows outward from what it knew instead of jumping, and it warms
 * the layout a little; with nothing born the layout cools and `advance` does nothing.
 *
 * Everything is a number: no id, no name and no word of a note is in here.
 */

/** Rest length of a connection (pt), and how far two nodes feel each other (pt). */
export const LINK = 40;

export const REACH = 96;

export const ALPHA_MIN = 0.0015;

const VELOCITY_DECAY = 0.58;

const MAX_STEP = 14;

export type Sim = {
  cap: number;
  ecap: number;
  /** Nodes loaded, and how many of them are in play (the first `active`). */
  n: number;
  active: number;
  /** Connections loaded. */
  m: number;
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  /** Disc radius (pt), weight 0..1, kind index. */
  r: Float32Array;
  w: Float32Array;
  kind: Uint8Array;
  /** When a node is due to enter (sim s), and when it did (what its birth animation runs from). */
  dueT: Float32Array;
  seenT: Float32Array;
  deg: Int32Array;
  ea: Int32Array;
  eb: Int32Array;
  /** When a connection was added (sim s): a connection between two old pages still draws itself on. */
  eAt: Float32Array;
  head: Int32Array;
  nxt: Int32Array;
  clock: number;
  alpha: number;
  seed: number;
  /** The first node is the centre and stays at the origin. */
  pin: boolean;
  /** The node a hand holds (-1 for none) and where the hand has it (world pt): it is moved there each step and the rest follow on their springs. */
  grab: number;
  grabX: number;
  grabY: number;
  /** The layout is being worked out ahead (reduced motion): births are then only shown, never moved. */
  settling: boolean;
  /** The last time a node was queued (sim s), to space a burst out. */
  tail: number;
  /** Pages that carry a name: [index, text, width]. */
  labels: { i: number; text: string; w: number }[];
  /** Fine names (a fact's), newest first: drawn only where zoomed in far enough and there is room (./batches). */
  fine: { i: number; text: string; w: number }[];
  /** A counter that moves whenever something drawn changed. */
  rev: number;
  /** What a step costs (ms, smoothed), and how many frames pass between steps when that is too much for the frame (1: every frame). */
  cost: number;
  every: number;
  frame: number;
  /** The person's time (s) since the layout last took a step: what the next step stands for. */
  owed: number;
};

function pow2(n: number): number {
  "worklet";
  let p = 16;
  while (p < n) p *= 2;
  return p;
}

/** mulberry32: the same sequence for the same seed, so a layout is the same every time. */
export function rand(sim: Sim): number {
  "worklet";
  sim.seed = (sim.seed + 0x6d2b79f5) | 0;
  let t = sim.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const REPEL = 150;

const SPRING = 0.55;

const GRAVITY = 0.022;

/** The sim's cooling: alpha falls by this share each step, and below `ALPHA_MIN` the layout is at rest. */
const ALPHA_DECAY = 0.0228;

/** How warm the layout stays while a hand holds a node. */
export const HELD_ALPHA = 0.45;

/** How much harder the connections of a held node pull than any other (so a fact held in the Facts view brings its page and the facts beside it along). */
const HELD_PULL = 4;

/**
 * One step of the forces. Returns nothing: positions and velocities are moved in place. `rate` is how many 60ths of a second this step stands
 * for (1 for a step a frame at sixty frames a second): the layout cools in the person's time, not in steps, so a device that can take only a few
 * steps a second settles and goes to sleep as soon as a fast one does, just from fewer steps.
 */
export function step(sim: Sim, rate = 1): void {
  "worklet";
  const n = sim.active;
  if (n === 0) return;
  const a = sim.alpha;
  const { x, y, vx, vy, w, r, head, nxt } = sim;
  // a held node is where the hand has it before any force is worked out, so its springs pull the others toward it
  const held = sim.grab >= 0 && sim.grab < n ? sim.grab : -1;
  if (held >= 0) {
    x[held] = sim.grabX;
    y[held] = sim.grabY;
    vx[held] = 0;
    vy[held] = 0;
  }
  const size = pow2(n * 2);
  const mask = size - 1;
  // cut-off repulsion on a hashed grid: each cell holds the nodes whose (x, y) fall in it
  head.fill(-1, 0, size);
  const inv = 1 / REACH;
  for (let i = 0; i < n; i++) {
    const h = (Math.imul(Math.floor(x[i] * inv), 73856093) ^ Math.imul(Math.floor(y[i] * inv), 19349663)) & mask;
    nxt[i] = head[h];
    head[h] = i;
  }
  const reach2 = REACH * REACH;
  for (let i = 0; i < n; i++) {
    const cxi = Math.floor(x[i] * inv);
    const cyi = Math.floor(y[i] * inv);
    const xi = x[i];
    const yi = y[i];
    const mi = 0.7 + w[i] * 0.6;
    // this cell (nodes after i) and the four cells ahead (east, south-west, south, south-east): every pair of neighbouring cells once
    for (let c = 0; c < 5; c++) {
      const dxc = c === 0 ? 0 : c === 1 ? 1 : c === 2 ? -1 : c === 3 ? 0 : 1;
      const dyc = c < 2 ? 0 : 1;
      const h = (Math.imul(cxi + dxc, 73856093) ^ Math.imul(cyi + dyc, 19349663)) & mask;
      for (let j = head[h]; j >= 0; j = nxt[j]) {
        if (c === 0 && j <= i) continue;
        let dx = x[j] - xi;
        let dy = y[j] - yi;
        let d2 = dx * dx + dy * dy;
        if (d2 >= reach2) continue;
        if (d2 < 0.01) {
          // on top of each other: a seeded nudge, never a division by zero
          dx = rand(sim) - 0.5;
          dy = rand(sim) - 0.5;
          d2 = dx * dx + dy * dy + 0.01;
        }
        const d = Math.sqrt(d2);
        // 1/d falling to nothing at the reach, so a node leaving the cut-off does not jolt; nodes closer than their discs push hard
        const gap = r[i] + r[j] + 3;
        const f = (REPEL * mi * (0.7 + w[j] * 0.6) * (1 / d - 1 / REACH) + (d < gap ? (gap - d) * 0.5 : 0)) * a;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        vx[i] -= fx;
        vy[i] -= fy;
        vx[j] += fx;
        vy[j] += fy;
      }
    }
  }
  // springs along the connections that are in play
  const { ea, eb, deg } = sim;
  const m = sim.m;
  for (let e = 0; e < m; e++) {
    const i = ea[e];
    const j = eb[e];
    if (i >= n || j >= n) continue;
    const dx = x[j] - x[i];
    const dy = y[j] - y[i];
    const d = Math.sqrt(dx * dx + dy * dy) + 0.0001;
    const hub = sim.pin && i === 0;
    const di = deg[i];
    const dj = deg[j];
    // a connection ending at a hub is soft, and longer, so a hub does not gather everything it touches into a knot
    // the held node's own connections pull harder, and the node at their other end is the one that moves: what a hand holds visibly brings its neighbours along
    const onHeld = held >= 0 && (i === held || j === held);
    const k = (hub ? 0.1 : 1) * SPRING * (1 / Math.min(di, dj) ** 0.6) * (onHeld ? HELD_PULL : 1);
    const rest = LINK + (r[i] + r[j]) * 0.5 + (hub ? 26 : 0) + Math.min(di, dj, 8) * 1.5;
    const f = ((d - rest) / d) * k * a;
    const fx = dx * f;
    const fy = dy * f;
    // the lighter end moves more: a leaf follows its hub, and the hub is not yanked about by every leaf it holds (d3's own rule: the end that moves takes the other end's share)
    const bias = onHeld ? (i === held ? 1 : 0) : di / (di + dj);
    vx[j] -= fx * bias;
    vy[j] -= fy * bias;
    vx[i] += fx * (1 - bias);
    vy[i] += fy * (1 - bias);
  }
  // a weak pull to the middle, then move
  const g = GRAVITY * a;
  const pin = sim.pin ? 1 : 0;
  for (let i = pin; i < n; i++) {
    if (i === held) continue;
    vx[i] -= x[i] * g;
    vy[i] -= y[i] * g;
    vx[i] *= VELOCITY_DECAY;
    vy[i] *= VELOCITY_DECAY;
    let sx = vx[i];
    let sy = vy[i];
    const s2 = sx * sx + sy * sy;
    if (s2 > MAX_STEP * MAX_STEP) {
      const s = MAX_STEP / Math.sqrt(s2);
      sx *= s;
      sy *= s;
      vx[i] = sx;
      vy[i] = sy;
    }
    x[i] += sx;
    y[i] += sy;
  }
  if (pin === 1 && held !== 0) {
    x[0] = 0;
    y[0] = 0;
    vx[0] = 0;
    vy[0] = 0;
  }
  // a hand holding a node keeps the layout warm: the others keep moving for as long as it is held
  const warm = held >= 0 && a < HELD_ALPHA ? HELD_ALPHA : a;
  sim.alpha = warm + (0 - warm) * (rate <= 1 ? ALPHA_DECAY : 1 - (1 - ALPHA_DECAY) ** rate);
  if (sim.alpha < ALPHA_MIN) sim.alpha = 0;
}

/** How hot a birth makes the layout (gentle: it never throws the graph about), and a full reset. */
const ALPHA_BIRTH = 0.22;

const ALPHA_START = 1;

/** The most 60ths of a second one step stands for, so the cooling never leaps (a layout that cools at once freezes where it stands). */
const MAX_RATE = 30;

/** The most births in one frame, so a burst of pages comes in over a moment instead of all at once. */
const BIRTHS_PER_FRAME = 6;

export type Load = {
  /** Start again from nothing. */
  reset: boolean;
  /** Appended nodes, four numbers each: kind, weight, due (sim s; -1 now), flags (1 centre). */
  nodes: number[];
  /** Appended connections, two node indices each. */
  edges: number[];
  /** Changed weights, two numbers each: node, weight. */
  patch: number[];
  /** A new set of names to draw, or null for the same. */
  labels: { i: number; text: string; w: number }[] | null;
  /** A new set of fine names, or null for the same. */
  fine: { i: number; text: string; w: number }[] | null;
  /** Work the final layout out first and only show pages arriving (reduced motion). */
  settle: boolean;
  /** Everything here is already there: no births to wait for, a layout worked out before the first frame. */
  warm: boolean;
  /** Reduced motion: pages fade in where they are (no spring) and nothing is drawn while the layout is worked out. */
  reduced: boolean;
};

export function emptyLoad(): Load {
  return { reset: false, nodes: [], edges: [], patch: [], labels: null, fine: null, settle: false, warm: false, reduced: false };
}

export function radiusOf(weight: number, centre: boolean): number {
  "worklet";
  return centre ? 11 : 3 + 5 * Math.max(0, Math.min(1, weight));
}

export function makeSim(cap = 128): Sim {
  "worklet";
  const ecap = cap * 3;
  return {
    cap,
    ecap,
    n: 0,
    active: 0,
    m: 0,
    x: new Float32Array(cap),
    y: new Float32Array(cap),
    vx: new Float32Array(cap),
    vy: new Float32Array(cap),
    r: new Float32Array(cap),
    w: new Float32Array(cap),
    kind: new Uint8Array(cap),
    dueT: new Float32Array(cap),
    seenT: new Float32Array(cap),
    deg: new Int32Array(cap),
    ea: new Int32Array(ecap),
    eb: new Int32Array(ecap),
    eAt: new Float32Array(ecap),
    head: new Int32Array(pow2(cap * 2)),
    nxt: new Int32Array(cap),
    clock: 0,
    alpha: 0,
    seed: 0x2f6e2b1,
    pin: false,
    grab: -1,
    grabX: 0,
    grabY: 0,
    settling: false,
    tail: -1,
    labels: [],
    fine: [],
    rev: 0,
    cost: 0,
    every: 1,
    owed: 0,
    frame: 0,
  };
}

function grown<T extends Float32Array | Int32Array | Uint8Array>(a: T, len: number): T {
  "worklet";
  const b = new (a.constructor as new (n: number) => T)(len);
  b.set(a);
  return b;
}

/** Room for `nodes` nodes and `edges` connections (a doubling, so adding one at a time stays cheap). */
export function reserve(sim: Sim, nodes: number, edges: number): void {
  "worklet";
  if (nodes > sim.cap) {
    let cap = sim.cap;
    while (cap < nodes) cap *= 2;
    sim.x = grown(sim.x, cap);
    sim.y = grown(sim.y, cap);
    sim.vx = grown(sim.vx, cap);
    sim.vy = grown(sim.vy, cap);
    sim.r = grown(sim.r, cap);
    sim.w = grown(sim.w, cap);
    sim.kind = grown(sim.kind, cap);
    sim.dueT = grown(sim.dueT, cap);
    sim.seenT = grown(sim.seenT, cap);
    sim.deg = grown(sim.deg, cap);
    sim.nxt = new Int32Array(cap);
    sim.head = new Int32Array(pow2(cap * 2));
    sim.cap = cap;
  }
  if (edges > sim.ecap) {
    let ecap = sim.ecap;
    while (ecap < edges) ecap *= 2;
    sim.ea = grown(sim.ea, ecap);
    sim.eb = grown(sim.eb, ecap);
    sim.eAt = grown(sim.eAt, ecap);
    sim.ecap = ecap;
  }
}

export function clearSim(sim: Sim): void {
  "worklet";
  sim.n = 0;
  sim.active = 0;
  sim.m = 0;
  sim.clock = 0;
  sim.alpha = 0;
  sim.seed = 0x2f6e2b1;
  sim.pin = false;
  sim.grab = -1;
  sim.settling = false;
  sim.tail = -1;
  sim.cost = 0;
  sim.owed = 0;
  sim.every = 1;
  sim.frame = 0;
  sim.labels = [];
  sim.fine = [];
  sim.rev++;
}

/** The root-mean-square distance of the nodes in play from the origin (pt). */
export function rms(sim: Sim): number {
  "worklet";
  let s = 0;
  const n = sim.active;
  for (let i = 0; i < n; i++) s += sim.x[i] * sim.x[i] + sim.y[i] * sim.y[i];
  return n > 0 ? Math.sqrt(s / n) : 0;
}

/** Put node `i` into play next to a page it is connected to (or at the edge of the graph, if it is connected to none yet). */
export function activate(sim: Sim, i: number, seen: number): void {
  "worklet";
  let sx = 0;
  let sy = 0;
  let c = 0;
  for (let e = 0; e < sim.m; e++) {
    const a = sim.ea[e];
    const b = sim.eb[e];
    const o = a === i ? b : b === i ? a : -1;
    if (o >= 0 && o < sim.active) {
      sx += sim.x[o];
      sy += sim.y[o];
      c++;
    }
  }
  const ang = rand(sim) * Math.PI * 2;
  if (c > 0) {
    const d = LINK * (0.55 + 0.35 * rand(sim));
    sim.x[i] = sx / c + Math.cos(ang) * d;
    sim.y[i] = sy / c + Math.sin(ang) * d;
  } else if (i === 0 && sim.pin) {
    sim.x[i] = 0;
    sim.y[i] = 0;
  } else {
    // no neighbour yet: at the edge of what is there, so it settles inward rather than landing on something
    const R = sim.active > 1 ? rms(sim) * 1.1 + LINK : LINK;
    sim.x[i] = Math.cos(ang) * R;
    sim.y[i] = Math.sin(ang) * R;
  }
  sim.vx[i] = 0;
  sim.vy[i] = 0;
  sim.seenT[i] = seen;
  if (i >= sim.active) sim.active = i + 1;
  if (sim.alpha < ALPHA_BIRTH) sim.alpha = ALPHA_BIRTH;
}

/** Milliseconds from any clock the runtime has (the UI runtime's performance, or Date). */
export function nowMs(): number {
  "worklet";
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

/**
 * Work the layout out ahead: up to `steps` steps within `budgetMs`. Used on first load (so the first frame is already a graph) and, a slice
 * a frame, for reduced motion (`settling`). Returns whether the layout is done (cooled).
 */
export function settleSlice(sim: Sim, steps: number, budgetMs: number): boolean {
  "worklet";
  const start = nowMs();
  if (sim.settling && sim.active < sim.n) {
    // everything enters, each near what it is connected to, in the order they were born (and keeps the time it will be shown at)
    for (let i = sim.active; i < sim.n; i++) activate(sim, i, sim.seenT[i]);
    sim.alpha = ALPHA_START;
  }
  let k = 0;
  while (k < steps && sim.alpha > 0) {
    step(sim);
    k++;
    if ((k & 3) === 0 && nowMs() - start > budgetMs) break;
  }
  if (sim.alpha === 0) sim.settling = false;
  sim.rev++;
  return sim.alpha === 0;
}

/** Add what the pages gained since the last load. */
export function applyLoad(sim: Sim, load: Load): void {
  "worklet";
  if (load.reset) clearSim(sim);
  const nodes = load.nodes;
  const add = nodes.length / 4;
  reserve(sim, sim.n + add, sim.m + load.edges.length / 2);
  for (let k = 0; k < add; k++) {
    const i = sim.n++;
    const weight = nodes[k * 4 + 1];
    const centre = (nodes[k * 4 + 3] & 1) === 1;
    if (i === 0 && centre) sim.pin = true;
    sim.kind[i] = nodes[k * 4];
    sim.w[i] = weight;
    sim.r[i] = radiusOf(weight, centre);
    sim.deg[i] = 0;
    sim.x[i] = 0;
    sim.y[i] = 0;
    sim.vx[i] = 0;
    sim.vy[i] = 0;
    const due = nodes[k * 4 + 2];
    if (load.warm) sim.dueT[i] = -1;
    else if (due >= 0) sim.dueT[i] = due;
    else {
      // queued for "now": a burst is spaced out a little, more the longer the queue
      const waiting = Math.max(1, sim.n - sim.active);
      const gap = Math.max(0.012, Math.min(0.08, 2.5 / waiting));
      sim.tail = sim.tail < sim.clock ? sim.clock : sim.tail + gap;
      sim.dueT[i] = sim.tail;
    }
  }
  const edges = load.edges;
  for (let k = 0; k < edges.length; k += 2) {
    const e = sim.m++;
    sim.ea[e] = edges[k];
    sim.eb[e] = edges[k + 1];
    sim.eAt[e] = load.warm || load.settle ? -10 : sim.clock;
    sim.deg[edges[k]]++;
    sim.deg[edges[k + 1]]++;
  }
  for (let k = 0; k < load.patch.length; k += 2) {
    const i = load.patch[k];
    if (i < sim.n) {
      sim.w[i] = load.patch[k + 1];
      sim.r[i] = radiusOf(load.patch[k + 1], sim.pin && i === 0);
    }
  }
  if (load.labels !== null) sim.labels = load.labels;
  if (load.fine !== null) sim.fine = load.fine;
  if (load.settle) {
    // the whole layout is worked out first, a slice of it each frame (`settleSlice`); births then only show
    sim.settling = true;
    for (let i = sim.active; i < sim.n; i++) sim.seenT[i] = Math.max(0, sim.dueT[i]);
  } else if (load.warm) {
    // already there: all in play at once, near their neighbours, and a good deal of the layout done before the first frame
    for (let i = sim.active; i < sim.n; i++) activate(sim, i, -10);
    sim.alpha = ALPHA_START;
    settleSlice(sim, 36, 90);
  }
  sim.rev++;
}

/** The cost of a step (ms) from which it is taken every second frame, and every third. */
export const COST_HALF = 4;

export const COST_THIRD = 8;

/** How long a birth animates (s), at most. */
export const ANIMATE = 1.1;

/** Whether something entered in the last second (its scale and its connections are still animating). */
function recent(sim: Sim): boolean {
  "worklet";
  const t = sim.clock - ANIMATE;
  const last = sim.active - 1;
  if (last >= 0 && sim.seenT[last] > t) return true;
  for (let e = sim.m - 1; e >= 0 && e >= sim.m - 40; e--) if (sim.eAt[e] > t) return true;
  return false;
}

/**
 * A frame: the clock moves, nodes due by now enter (a few at a time), and the layout takes a step (two when a frame ran long) while it
 * is warm. Returns whether anything moved or arrived, so a still graph costs nothing to draw.
 */
export function advance(sim: Sim, dt: number, real = dt): boolean {
  "worklet";
  if (sim.settling) return false;
  const before = sim.clock;
  sim.clock += dt;
  sim.owed += real;
  let moved = false;
  let births = 0;
  // a slow frame takes in as many as the frames it stands for
  const room = BIRTHS_PER_FRAME * Math.max(1, Math.min(MAX_RATE, Math.round(real * 60)));
  while (sim.active < sim.n && sim.dueT[sim.active] <= sim.clock && births < room) {
    activate(sim, sim.active, sim.clock);
    births++;
    moved = true;
  }
  if (sim.alpha > 0) {
    sim.frame++;
    if (sim.frame % sim.every === 0) {
      const t0 = nowMs();
      // the step stands for the time since the last one (a frame in sixty is one), up to a limit: a layout that cooled in one leap would freeze
      const rate = Math.max(1, Math.min(MAX_RATE, sim.owed * 60));
      sim.owed = 0;
      step(sim, rate);
      // a frame that ran long steps twice, unless steps are already too dear to take every frame
      if (dt > 0.025 && sim.every === 1) step(sim);
      const spent = nowMs() - t0;
      sim.cost += (spent - sim.cost) * 0.15;
      // a step too dear for a frame is taken every second or third frame instead: the layout settles slower, the frames hold
      sim.every = sim.cost > COST_THIRD ? 3 : sim.cost > COST_HALF ? 2 : 1;
    }
    moved = true;
  } else {
    // asleep: no time is owed, so a wake's first step is the size of a frame, not of the whole sleep
    sim.owed = 0;
  }
  // a birth's animation and an edge drawing itself on keep the picture changing a moment after
  if (!moved && sim.clock - before > 0 && recent(sim)) moved = true;
  if (moved) sim.rev++;
  return moved;
}

/** The world's extent in play: a box round the middle of the nodes (`spread` times the rms distance from the middle: 2.6 keeps nearly all), so a far-flung page does not shrink the view. */
export function extent(sim: Sim, out: { x0: number; y0: number; x1: number; y1: number }, spread = 2.6): void {
  "worklet";
  const n = sim.active;
  if (n === 0) {
    out.x0 = -LINK;
    out.y0 = -LINK;
    out.x1 = LINK;
    out.y1 = LINK;
    return;
  }
  const R = rms(sim);
  const cut = Math.max(R * spread, LINK * 2);
  let x0 = 1e9;
  let y0 = 1e9;
  let x1 = -1e9;
  let y1 = -1e9;
  for (let i = 0; i < n; i++) {
    const px = sim.x[i];
    const py = sim.y[i];
    if (px * px + py * py > cut * cut) continue;
    const rr = sim.r[i];
    if (px - rr < x0) x0 = px - rr;
    if (py - rr < y0) y0 = py - rr;
    if (px + rr > x1) x1 = px + rr;
    if (py + rr > y1) y1 = py + rr;
  }
  out.x0 = x0;
  out.y0 = y0;
  out.x1 = x1;
  out.y1 = y1;
}

/** The node nearest the world point (wx, wy) within `reach` (pt), or -1. */
export function nearest(sim: Sim, wx: number, wy: number, reach: number): number {
  "worklet";
  let best = -1;
  let bd = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sim.active; i++) {
    if (sim.seenT[i] > sim.clock) continue;
    const dx = sim.x[i] - wx;
    const dy = sim.y[i] - wy;
    // a disc counts from its edge, so a big one is easier to hit than a small one beside it
    const d = Math.sqrt(dx * dx + dy * dy) - sim.r[i];
    if (d < reach && d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

/** A hand takes node `i`, at the world point (wx, wy). The centre can be held too: it goes back to the origin on release. */
export function grabNode(sim: Sim, i: number, wx: number, wy: number): boolean {
  "worklet";
  if (i < 0 || i >= sim.active) return false;
  sim.grab = i;
  sim.grabX = wx;
  sim.grabY = wy;
  if (sim.alpha < HELD_ALPHA) sim.alpha = HELD_ALPHA;
  sim.rev++;
  return true;
}

/** The hand moved: the held node follows on the next step. */
export function moveGrab(sim: Sim, wx: number, wy: number): void {
  "worklet";
  if (sim.grab < 0) return;
  sim.grabX = wx;
  sim.grabY = wy;
  if (sim.alpha < HELD_ALPHA) sim.alpha = HELD_ALPHA;
}

/** The hand let go: the node is free, with the velocity of the throw (capped), and the layout settles from where it is. */
export function releaseGrab(sim: Sim, vx = 0, vy = 0): void {
  "worklet";
  const i = sim.grab;
  if (i < 0) return;
  sim.grab = -1;
  if (i < sim.active) {
    const s2 = vx * vx + vy * vy;
    const cap = 10;
    const f = s2 > cap * cap ? cap / Math.sqrt(s2) : 1;
    sim.vx[i] = vx * f;
    sim.vy[i] = vy * f;
  }
  if (sim.alpha < 0.3) sim.alpha = 0.3;
  sim.rev++;
}

/** The node the held one has come near that it is connected to (so a hand can feel a snap), or -1. */
export function snapTarget(sim: Sim, reach: number): number {
  "worklet";
  const g = sim.grab;
  if (g < 0) return -1;
  let best = -1;
  let bd = reach;
  for (let e = 0; e < sim.m; e++) {
    const a = sim.ea[e];
    const b = sim.eb[e];
    const o = a === g ? b : b === g ? a : -1;
    if (o < 0 || o >= sim.active) continue;
    const dx = sim.x[o] - sim.x[g];
    const dy = sim.y[o] - sim.y[g];
    const d = Math.sqrt(dx * dx + dy * dy) - sim.r[o] - sim.r[g];
    if (d < bd) {
      bd = d;
      best = o;
    }
  }
  return best;
}
