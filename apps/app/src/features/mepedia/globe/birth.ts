/**
 * The globe being born: the first time a person's globe exists (onboarding, right after their import is filed), the live globe's own model
 * and renderer run through a first-time choreography instead of arriving. This is its timing, as plain numbers and pure functions (worklets:
 * the native canvas reads them on the UI thread inside its picture, the web on its own frames), so the whole sequence is tested without a
 * screen (./birth.test.ts).
 *
 *   const plan = birthPlan(model.pages.map((p) => p.ring), model.links.length)
 *   popAt(plan, i, t)        // a disc's scale and opacity at t (s)
 *   nameAt(plan, i, t)       // its name's opacity, a beat after the disc
 *   linkAt(plan, k, t)       // how much of a connection's stroke is drawn
 *
 * Beat by beat (s; `few` is seven pages, `many` sixty, and every figure scales between them):
 *
 *   0       You, at the centre, as a point of light (`sparkAt`); your disc pops out of it at 0.22
 *   0.12    a wireframe sphere condenses round you from scattered points: each spirals in from 1.7 to 2.8 radii on an ease-out, a seeded
 *           delay apart (`wireAt`)
 *   0.55    the meridians draw on from the north pole, one a beat after another (`meridianAt`)
 *   0.9     the pages arrive ring by ring, the closest first: within a ring in score order (the model's order), staggered so a ring takes
 *           at most its span; each disc pops on a spring (0.32 s, ζ 0.6: a 9.5% overshoot) and its name fades up 0.14 s after, on ease-out
 *   last    the connections arc in, each a single stroke drawn from one page to the other on ease-out, staggered within 0.3 s
 *   then    the light makes its one pass across the globe (`sheenAt`), and it settles: the wire falls to a whisper, the count lands, a
 *           success haptic; after that it turns slowly on its own (`yawAt`)
 *
 * The whole of it is under four seconds for any number of pages (`BIRTH_MAX`), a tap jumps to its end (`plan.total`), and Reduce Motion
 * never plays it: the settled globe fades in.
 */
import { seeded } from "./sphere";

/** Never as long as this (s), however many pages: the owner's "under 4 seconds". */
export const BIRTH_MAX = 4;

/** When your point of light appears, and when your disc pops out of it. */
const SPARK = 0.5;
const YOU_POP = 0.22;
/** The sphere's points: how many, when they gather (the first's start, the latest's delay) and how long each takes. */
const WIRE_N = 150;
const WIRE_AT = 0.12;
const WIRE_SPREAD = 0.3;
const WIRE_DUR = 0.55;
/** The meridians (great circles through the poles, then the equator): when the first starts, the beat between them, how long each draws. */
const MERIDIANS = 6;
const MERIDIAN_AT = 0.55;
const MERIDIAN_STEP = 0.045;
const MERIDIAN_DUR = 0.5;
/** Points along each meridian. */
const MERIDIAN_PTS = 72;
/** The first ring's start, the longest each ring's arrivals may spread over (rings 1–3), the beat between rings, and the closest two arrivals. */
const PAGES_AT = 0.9;
const RING_SPAN = [0, 0.25, 0.35, 0.45] as const;
const RING_GAP = 0.1;
const STAGGER_MAX = 0.07;
/** A disc's pop: how long until it has settled (the spring's own time, ~5 time constants), and the name's lag and fade. */
export const POP = 0.5;
const POP_RESPONSE = 0.32;
const POP_ZETA = 0.6;
/** The disc starts this big (never from nothing), and is whole after this long. */
const POP_FROM = 0.3;
const POP_FADE = 0.08;
const NAME_LAG = 0.14;
const NAME_FADE = 0.28;
/** The connections: the beat after the last arrival, the longest their starts spread over, the closest two, and each stroke's draw. */
const LINKS_AFTER = 0.15;
const LINK_SPAN = 0.3;
const LINK_STAGGER = 0.03;
export const LINK_DUR = 0.35;
/** The light's one pass: how long, and how far into the connections it starts (it overlaps their end). */
const SHEEN = 0.6;
const SHEEN_OVERLAP = 0.15;
/** After it settles: the count's landing, before which the moment isn't over. */
const LAND = 0.3;
/** The wire's opacity at its brightest and once settled (a whisper; the live globe draws no sphere). */
export const WIRE_PEAK = 0.55;
export const WIRE_REST = 0.16;
/** After settling: a slow sway (rad), eased in from still, one swing every SWAY_PERIOD s. */
const SWAY = 0.4;
const SWAY_PERIOD = 32;

export type BirthPlan = {
  /** Per page, in the model's order: when its disc starts to pop (s). You pop out of your point of light. */
  pop: number[];
  /** Per connection, in the model's order: when its stroke starts. */
  link: number[];
  /** When each ring with pages starts (rings 1–3, in order): a light haptic each. */
  rings: number[];
  /** The sphere's points: per point x, y, z (where it lands, a unit vector), its start radius, its swirl (rad), its delay (s). */
  wire: number[];
  /** The meridians: per line, its points' x, y, z, and its start (s) in `meridianAt`. */
  meridians: number[][];
  meridianAt: number[];
  /** The light's pass. */
  sheen: number;
  /** It settles: the wire at rest, the Continue button, the success haptic. */
  settle: number;
  /** The whole moment, the count landed: where a tap jumps to. Under BIRTH_MAX. */
  total: number;
  /** How many pages it draws (You among them), and how many pages have arrived by each pop, in time order: for the count. */
  drawn: number;
  order: number[];
};

/** Ease-out (cubic), clamped. */
function out3(x: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, x));
  return 1 - (1 - t) * (1 - t) * (1 - t);
}

/** Ease-out (quart), clamped: the draws. */
function out4(x: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, x));
  const u = 1 - t;
  return 1 - u * u * u * u;
}

/** A spring's step response (response s, damping ratio ζ < 1) at τ s: 0 → 1, overshooting once. */
export function springStep(tau: number, response = POP_RESPONSE, zeta = POP_ZETA): number {
  "worklet";
  if (tau <= 0) return 0;
  const w = (2 * Math.PI) / response;
  const wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * tau) * (Math.cos(wd * tau) + ((zeta * w) / wd) * Math.sin(wd * tau));
}

/** The sphere's points, seeded (the same every time): a Fibonacci sphere, each with a start radius, a swirl and a delay. */
const WIRE: number[] = (() => {
  const out: number[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < WIRE_N; i++) {
    const y = 1 - (2 * (i + 0.5)) / WIRE_N;
    const r = Math.sqrt(1 - y * y);
    const th = i * golden;
    const id = `wire-${i}`;
    out.push(r * Math.cos(th), y, r * Math.sin(th), 1.7 + 1.1 * seeded(id, 1), 0.9 + 0.8 * seeded(id, 2), WIRE_SPREAD * seeded(id, 3));
  }
  return out;
})();

/**
 * Six great circles through the poles (every 30° of longitude), each from the north pole round, then the equator from the front. The
 * quiet globe draws the same sphere (./quiet, ./scene).
 */
export const LINES: number[][] = (() => {
  const out: number[][] = [];
  for (let k = 0; k < MERIDIANS; k++) {
    const lon = (k * Math.PI) / MERIDIANS;
    const pts: number[] = [];
    for (let i = 0; i <= MERIDIAN_PTS; i++) {
      const s = (i / MERIDIAN_PTS) * Math.PI * 2;
      // y down: the north pole is (0, −1, 0)
      pts.push(Math.sin(s) * Math.cos(lon), -Math.cos(s), Math.sin(s) * Math.sin(lon));
    }
    out.push(pts);
  }
  const eq: number[] = [];
  for (let i = 0; i <= MERIDIAN_PTS; i++) {
    const s = (i / MERIDIAN_PTS) * Math.PI * 2;
    eq.push(Math.sin(s), 0, Math.cos(s));
  }
  out.push(eq);
  return out;
})();

/**
 * The plan for a globe of these pages (each one's ring in the model's order, You as ring 0, a page the globe doesn't draw as −1) and this
 * many connections. Pages of a ring arrive in the model's order, which is closest first (the derived pages' score).
 */
export function birthPlan(rings: readonly number[], links: number): BirthPlan {
  const pop = rings.map(() => -1);
  const starts: number[] = [];
  let at = PAGES_AT;
  let last = YOU_POP;
  for (let ring = 1; ring <= 3; ring++) {
    const of = rings.flatMap((r, i) => (r === ring ? [i] : []));
    if (of.length === 0) continue;
    const step = of.length > 1 ? Math.min(STAGGER_MAX, RING_SPAN[ring] / (of.length - 1)) : 0;
    of.forEach((i, k) => {
      pop[i] = at + k * step;
    });
    starts.push(at);
    last = at + (of.length - 1) * step;
    at = last + RING_GAP;
  }
  rings.forEach((r, i) => {
    if (r === 0) pop[i] = YOU_POP;
  });
  const linkAt = last + LINKS_AFTER;
  const linkStep = links > 1 ? Math.min(LINK_STAGGER, LINK_SPAN / (links - 1)) : 0;
  const link = Array.from({ length: links }, (_, k) => linkAt + k * linkStep);
  const linksEnd = links > 0 ? linkAt + (links - 1) * linkStep + LINK_DUR : 0;
  // the light passes once the pages have popped and the connections are nearly drawn (it overlaps their end)
  const sheen = Math.max(last + POP * 0.6, linksEnd - SHEEN_OVERLAP, MERIDIAN_AT + MERIDIANS * MERIDIAN_STEP + MERIDIAN_DUR - 0.2);
  const settle = sheen + SHEEN;
  const meridianAt = LINES.map((_, k) => MERIDIAN_AT + k * MERIDIAN_STEP);
  const order = pop
    .map((t, i) => ({ t, i }))
    .filter((p) => p.t >= 0)
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((p) => p.t);
  return { pop, link, rings: starts, wire: WIRE, meridians: LINES, meridianAt, sheen, settle, total: settle + LAND, drawn: order.length, order };
}

/** A page's disc at t: its scale (from POP_FROM, overshooting once, settling at 1) and its opacity. Before its pop: nothing. */
export function popAt(plan: BirthPlan, i: number, t: number): { s: number; a: number } {
  "worklet";
  const start = plan.pop[i] ?? -1;
  if (start < 0 || t < start) return { s: POP_FROM, a: 0 };
  const tau = t - start;
  if (tau >= POP) return { s: 1, a: 1 };
  return { s: POP_FROM + (1 - POP_FROM) * springStep(tau), a: Math.min(1, tau / POP_FADE) };
}

/** A page's name at t: it fades up on ease-out a beat after its disc starts. */
export function nameAt(plan: BirthPlan, i: number, t: number): number {
  "worklet";
  const start = plan.pop[i] ?? -1;
  if (start < 0) return 0;
  return out3((t - start - NAME_LAG) / NAME_FADE);
}

/** How much of connection k is drawn at t (0..1): one stroke, on ease-out. */
export function linkAt(plan: BirthPlan, k: number, t: number): number {
  "worklet";
  const start = plan.link[k] ?? 0;
  return out4((t - start) / LINK_DUR);
}

/** How much of meridian k is drawn at t (0..1). */
export function meridianAt(plan: BirthPlan, k: number, t: number): number {
  "worklet";
  return out4((t - (plan.meridianAt[k] ?? 0)) / MERIDIAN_DUR);
}

/** Sphere point j at t: how far it has come in (0..1, ease-out) once its delay has passed. */
export function wireAt(plan: BirthPlan, j: number, t: number): number {
  "worklet";
  return out3((t - WIRE_AT - plan.wire[j * 6 + 5]) / WIRE_DUR);
}

/** The wire's opacity at t: up as it gathers, at its peak while the pages arrive, down to a whisper as it settles. */
export function wireAlpha(plan: BirthPlan, t: number): number {
  "worklet";
  if (t >= plan.settle) return WIRE_REST;
  const fall = out3((t - plan.sheen) / (plan.settle - plan.sheen));
  return WIRE_PEAK + (WIRE_REST - WIRE_PEAK) * fall;
}

/** Your point of light at t: how big (0..1 of its reach) and how bright; it gives way to your disc. */
export function sparkAt(t: number): { k: number; a: number } {
  "worklet";
  if (t <= 0 || t >= SPARK + 0.25) return { k: 0, a: 0 };
  const up = out3(t / 0.24);
  const down = 1 - out3((t - SPARK * 0.6) / 0.45);
  return { k: up, a: Math.max(0, up * down) };
}

/** The light's pass at t: where its band is across the globe (0 → 1), or −1 when it isn't passing. */
export function sheenAt(plan: BirthPlan, t: number): number {
  "worklet";
  if (t < plan.sheen || t > plan.sheen + SHEEN) return -1;
  // the brand's long tail: quick across the middle, slow off the far edge
  return out3((t - plan.sheen) / SHEEN);
}

/** The globe's own turn at t (rad): still while it's built, then a slow sway eased in from still (never under Reduce Motion). */
export function yawAt(plan: BirthPlan, t: number, reduced: boolean): number {
  "worklet";
  if (reduced || t <= plan.total) return 0;
  const w = (2 * Math.PI) / SWAY_PERIOD;
  // 1 − cos starts with no speed: the turn begins as gently as it ends a swing
  return (-SWAY * (1 - Math.cos(w * (t - plan.total)))) / 2;
}

/** How many of the rings' haptic marks t has passed. */
export function ringsAt(plan: BirthPlan, t: number): number {
  "worklet";
  let n = 0;
  for (const at of plan.rings) if (t >= at) n++;
  return n;
}

/**
 * Whether a ring arrived between two reads of `ringsAt` (a light haptic): any step on, so a slow frame that passes two rings' starts is
 * still felt (once); never on the first read (`before` null) or a step back.
 */
export function ringArrived(before: number | null, now: number): boolean {
  "worklet";
  return before !== null && now > before;
}

/** How many pages have arrived by t (You among them). */
export function arrivedAt(plan: BirthPlan, t: number): number {
  "worklet";
  let n = 0;
  for (const at of plan.order) if (t >= at) n++;
  return n;
}
