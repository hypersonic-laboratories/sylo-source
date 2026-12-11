/**
 * One frame of the globe: where everything is, how far back, and how bright, for the camera now.
 * A worklet: the native canvas runs it on the UI thread inside its picture; the web runs it in its
 * own frame loop. Both renderers only paint what this returns, in this order:
 *
 *   stars · the far side (its dotted lines and its pages, small and faint) · the near side's
 *   dotted lines · each page nearest last (your glow under you; a disc, then its name or, zoomed
 *   in, its card) · the light
 *
 * A constellation, not an orb (the founder: "dotted lines like constellation that animates, with
 * the bubble of who you are … having an animated glowing effect"): the pages are stars on a sphere
 * no one draws, the links between them dotted lines whose dots flow from you outward (and from each
 * link's first page), and your own bubble breathes a glow with a ring that leaves it now and then.
 * Both run on the ambient clock (`t`): 0 holds them still (Reduce Motion, a screen out of sight).
 *
 * Depth: a page shrinks and dims toward the rim (its z) and turns into a faint star on the far side;
 * its name comes in over a short turn as the page faces you and then stays whole (a crowded globe waits longer for pages that matter little, and
 * drops the links between them), so the horizon stays clean. Links curve over the sphere
 * (arcPoints), and each dot is as bright as its own depth, so a line fades as it goes round the back. The dots are fixed to their
 * lines (./dots): a turn or a pinch carries them with the line, and only the flow moves them along it.
 *
 * A small world (you alone, or a few pages) hangs on a sphere drawn at a whisper (./quiet): the born globe's meridians, turning slowly
 * round you on the ambient clock while you stay at the front, fading out as pages come.
 *
 * Level of detail, as Google Earth's: at rest the front of the globe carries names; zooming in
 * brings names to more of it, then cards (name and what it is to you) to the pages facing you.
 * Names and cards never overlap: a lower one fades by how much it's covered (continuous, so nothing
 * pops while the globe turns), the picked page first, then the one under the pointer, then You,
 * then the nearest.
 */
import { type BirthPlan, LINES, linkAt, meridianAt, nameAt, popAt, sheenAt, sparkAt, wireAlpha, wireAt, yawAt } from "./birth";
import { dotAlpha, dotPhase, dotSpacing, firstDot } from "./dots";
import type { GModel } from "./model";
import { quietTurn } from "./quiet";
import { rot, type TurnT, turnOf } from "./sphere";

/** The stage and the camera, as the frame reads them. */
export type CamIn = {
  yaw: number;
  pitch: number;
  zoom: number;
  /** The stage's size (pt), the globe's centre in it, and its radius at zoom 1. */
  w: number;
  h: number;
  cx: number;
  cy: number;
  r0: number;
};

/** What's picked, lit and moving, as the frame reads it. */
export type StateIn = {
  /** The picked page (index), or −1. */
  sel: number;
  /** 0 → 1 as a pick lands (the disc's swell, its links' colour). */
  selT: number;
  /** How bright the rest of the globe is while a page is picked (1 → 0.5). */
  back: number;
  /** Per page: 1 lit by the chip, 0 receding (empty: every page lit). */
  focus: readonly number[];
  /** 0 → 1 as a chip's pages light and the rest recede. */
  focusT: number;
  /** The page under the pointer (web), or −1. */
  hover: number;
  /** 0 → 1: the first moment (the globe arriving); 1 at rest. */
  reveal: number;
  /** 0 → 1: the light's one pass from you to the picked page; −1 when none. */
  light: number;
  /** The ambient clock (s): the lines' dots flow and your glow breathes; 0 holds both still. */
  t: number;
  /**
   * The globe being born (./birth), at its own clock `t` (s), or absent: its pages pop in ring by ring, its connections draw on, a wire
   * sphere gathers round you and the light passes once; `reduced` holds its own turn still.
   */
  birth?: { t: number; plan: BirthPlan; reduced: boolean } | null;
};

export type NodeOut = {
  i: number;
  x: number;
  y: number;
  z: number;
  /** Disc radius now (pt). */
  r: number;
  /** The disc's opacity. */
  a: number;
  /** The name's and the card's opacity (after level of detail and collisions). */
  name: number;
  card: number;
  /** Picked (solid disc, a ring). */
  strong: boolean;
  /** The name or card's box (for collisions and hits): left, top, width, height. */
  bx: number;
  by: number;
  bw: number;
  bh: number;
};

/** Dots drawn alike (one call each): x, y pairs. `wire`: the points a sphere being born gathers from (drawn as a line's). */
export type DotRun = { kind: "link" | "spoke" | "hover" | "wire"; a: number; back: boolean; pts: number[] };

/**
 * What only a globe being born draws besides its pages (./birth): the meridians drawing on (a stroke per run, the near side's brighter),
 * your point of light, the light's one pass across the globe, and the bright tip of each connection still being drawn.
 */
/** A meridian's run on one side of the globe: its opacity, which side, and its x, y points on the stage. */
export type Stroke = { a: number; back: boolean; pts: number[] };

export type BirthFrame = {
  strokes: Stroke[];
  /** Your point of light: where, its reach (pt) and its brightness; none once your disc has taken over. */
  spark: { x: number; y: number; reach: number; a: number } | null;
  /** The light's band across the globe, 0 → 1 (its brightness falls off at both ends), or −1. */
  sheen: number;
  /** x, y, alpha per tip. */
  heads: number[];
};

/** Your glow: one breath every BREATH s, and a ring leaving you on each one. */
const BREATH = 3.6;

export type Frame = {
  cx: number;
  cy: number;
  R: number;
  /** The stage's size, and how far the globe has grown past its top or foot (0..1): the edges fade then. */
  w: number;
  h: number;
  edge: number;
  zoom: number;
  /** The whole globe's opacity (the first moment). */
  alpha: number;
  /** x, y, size, alpha per star. */
  stars: number[];
  /** The links' dots, bucketed by kind, side and brightness. */
  dots: DotRun[];
  /** The far side's pages (faint stars). */
  back: NodeOut[];
  /** The near side's pages, farthest first. */
  front: NodeOut[];
  /** The picked page's own links, in its colour: from page, to page, its near side's dots (x, y), flowing out of the pick. */
  kin: { from: number; to: number; dots: number[] }[];
  /** Your glow: its breath (0 → 1 → 0; ½ held still), and the ring leaving you (0 → 1; −1 none). */
  glow: { breath: number; ring: number };
  /** The light's one pass: its path (x, y points) and where its head is (0..1); null when none. */
  light: { pts: number[]; t: number } | null;
  /** The globe being born: what it draws besides its pages, or null. */
  birth: BirthFrame | null;
  /** The quiet globe's sphere (./quiet): its meridians at a whisper, or null where the world is big enough (or being born). */
  sphere: { strokes: Stroke[] } | null;
};

/** Smoothstep, clamped. */
function ss(e0: number, e1: number, x: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * How much a page matters to what the globe shows of it (0..1), for thinning a crowded globe: you and the inner ring whole, the second
 * ring a little less, the far side's pages least (they come forward as you turn to them); a page the person demoted, a little less.
 */
const RING_MATTERS = [1, 1, 0.85, 0.35] as const;
function matters(p: { you: boolean; ring: number; dim: number }): number {
  "worklet";
  return p.you ? 1 : (RING_MATTERS[p.ring] ?? 0.35) * (0.7 + 0.3 * p.dim);
}
/** The angle (rad) between two pages on the globe. */
function spanOf(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  "worklet";
  return Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z)));
}
/** How crowded a globe is, 0 (a dozen pages or fewer: everything is drawn) to 1 (forty and more: only what matters is). */
function crowdOf(pages: number): number {
  "worklet";
  return ss(14, 44, pages);
}

/** How bright a line is at depth z: full facing you, dimmer round the sides, faint across the far side. */
function depthOf(z: number): number {
  "worklet";
  return 0.2 + 0.8 * ss(-0.5, 0.6, z);
}

/**
 * Who keeps their name when two collide: the picked page, the one under the pointer, You, then the nearest. While a globe is born, the one
 * that arrived first: a name fading up never pushes out one already there (`pop`: when each arrived).
 */
function rank(n: NodeOut, picked: number, hover: number, you: number, pop: readonly number[] | null): number {
  "worklet";
  if (pop) return (n.i === you ? 8 : 0) + 4 - Math.min(4, Math.max(0, pop[n.i] ?? 4)) + n.z * 0.001;
  return (n.i === picked ? 8 : 0) + (n.i === hover ? 4 : 0) + (n.i === you ? 2 : 0) + n.z;
}

/**
 * A meridian (world x, y, z points) under the turn `t`, drawn on up to `drawn` of the way (0..1, the last point part of a step), split
 * where it goes round the back (fainter there, 0.35 of `a`): each run pushed onto `out`.
 */
function meridianStrokes(line: readonly number[], drawn: number, t: TurnT, cx: number, cy: number, R: number, a: number, out: Stroke[]) {
  "worklet";
  const n = line.length / 3;
  const last = drawn * (n - 1);
  let run: number[] = [];
  let behind = false;
  let px = 0;
  let py = 0;
  let pz = 0;
  for (let q = 0; q <= Math.ceil(last) && q < n; q++) {
    let [x, y, z] = rot(t, line[q * 3], line[q * 3 + 1], line[q * 3 + 2]);
    if (q > last) {
      const f = last - (q - 1);
      x = px + (x - px) * f;
      y = py + (y - py) * f;
      z = pz + (z - pz) * f;
    }
    const back = z < 0;
    if (q > 0 && back !== behind) {
      // cut where it crosses the rim: the two runs meet there
      const f = pz / (pz - z);
      const mx = cx + (px + (x - px) * f) * R;
      const my = cy + (py + (y - py) * f) * R;
      run.push(mx, my);
      if (run.length >= 4) out.push({ a: a * (behind ? 0.35 : 1), back: behind, pts: run });
      run = [mx, my];
    }
    behind = back;
    run.push(cx + x * R, cy + y * R);
    px = x;
    py = y;
    pz = z;
  }
  if (run.length >= 4) out.push({ a: a * (behind ? 0.35 : 1), back: behind, pts: run });
}

/** pt kept clear between a name or card and the stage's side. */
const EDGE_PAD = 4;
/** The zoomed card's inner padding (pt), and its widest (a long role wraps to an ellipsis). */
export const CARD_PAD = 10;
const CARD_MAX = 200;

export function frameOf(m: GModel, c: CamIn, s: StateIn): Frame {
  "worklet";
  const born = s.birth ?? null;
  const t = turnOf(c.yaw + (born ? yawAt(born.plan, born.t, born.reduced) : 0), c.pitch);
  const R = c.r0 * c.zoom;
  const { cx, cy } = c;
  const look = m.look;
  const text = m.text;
  const rv = s.reveal;
  const alpha = ss(0, 0.35, rv);
  const linesIn = ss(0.45, 0.9, rv);
  // discs grow a little as you come closer (positions spread faster, so names keep their room)
  const near = Math.pow(c.zoom, 0.35);
  const anyFocus = s.focus.length > 0;

  // ── stars: on the sky's sphere, turning a tenth as fast as the globe (they're far away)
  const stars: number[] = [];
  const st = turnOf(c.yaw * 0.1, c.pitch * 0.1);
  const S = 0.62 * Math.hypot(c.w, c.h);
  for (let i = 0; i < m.stars.length; i += 5) {
    const [x, y, z] = rot(st, m.stars[i], m.stars[i + 1], m.stars[i + 2]);
    if (z <= 0.05) continue;
    const sx = c.w / 2 + S * x;
    const sy = c.h / 2 + S * y;
    if (sx < -4 || sx > c.w + 4 || sy < -4 || sy > c.h + 4) continue;
    stars.push(sx, sy, m.stars[i + 3], m.stars[i + 4] * ss(0.05, 0.4, z) * alpha);
  }

  // ── lines: dotted, the dots bucketed by kind, side and brightness, so each run is one draw call
  const dots: DotRun[] = [];
  const runAt = (kind: DotRun["kind"], a: number, back: boolean) => {
    const q = Math.round(a * 16) / 16;
    for (let k = 0; k < dots.length; k++) {
      const r = dots[k];
      if (r.kind === kind && r.back === back && r.a === q) return r;
    }
    const r: DotRun = { kind, a: q, back, pts: [] };
    dots.push(r);
    return r;
  };
  // the dots are fixed to their lines (./dots): spaced along each line on the globe, in pt of the globe at rest, never along the line as
  // it shows on the stage (a turn or a pinch slid every dot along it then); the clock moves them all on together
  const phase = dotPhase(s.t);
  const spacing = dotSpacing(c.zoom);
  const atRest = c.r0;
  /**
   * Projects a link (world x, y, z points; `fromEnd` walks it from its last) and drops its dots along it (./dots), each as bright as
   * its own depth; `kinOut` takes the near side's dots instead (the pick's own links, drawn in its colour).
   */
  const addDots = (pts: readonly number[], fromEnd: boolean, kind: DotRun["kind"], base: number, kinOut: number[] | null, upto = 1): number[] | null => {
    if (base <= 0.004 && !kinOut) return null;
    const n = pts.length / 3;
    // a stroke being drawn on (a globe being born): its points up to `upto` of the way, the last one part of a step
    const last = upto >= 1 ? n - 1 : upto * (n - 1);
    let px = 0;
    let py = 0;
    let pz = 0;
    // the last point's view-space x, y (for a tip part of a step on, and the length along the line on the globe)
    let px0 = 0;
    let py0 = 0;
    const first = firstDot(phase, spacing);
    let along = first.along;
    let count = first.k;
    for (let q = 0; q < n && q <= Math.ceil(last); q++) {
      const j = (fromEnd ? n - 1 - q : q) * 3;
      let [x, y, z] = rot(t, pts[j], pts[j + 1], pts[j + 2]);
      if (q > last) {
        // the tip: part of the way from the point before
        const f = last - (q - 1);
        x = px0 + (x - px0) * f;
        y = py0 + (y - py0) * f;
        z = pz + (z - pz) * f;
      }
      const sx = cx + x * R;
      const sy = cy + y * R;
      if (q > 0) {
        // this piece's length on the globe at rest (a turn keeps lengths, so the view-space points measure it)
        const l = Math.hypot(x - px0, y - py0, z - pz) * atRest;
        const dx = sx - px;
        const dy = sy - py;
        while (along <= l) {
          const u = l > 0 ? along / l : 0;
          const dz = pz + (z - pz) * u;
          const ux = px + dx * u;
          const uy = py + dy * u;
          const k = dotAlpha(count, spacing);
          if (kinOut && dz >= 0) {
            // the pick's own links are one paint (its colour): a dot in between joins them once it is half there
            if (k >= 0.5) kinOut.push(ux, uy);
          } else {
            const a = base * depthOf(dz) * k * (dz < 0 ? farK : 1);
            if (a > 0.004) runAt(kind, a, dz < 0).pts.push(ux, uy);
          }
          along += spacing.step;
          count += 1;
        }
        along -= l;
      }
      px0 = x;
      py0 = y;
      px = sx;
      py = sy;
      pz = z;
    }
    // where it ended (the tip of a stroke being drawn on): x, y on the stage, and its depth
    return [px, py, pz];
  };

  // a crowded globe (dozens of pages) thins itself so the front reads: a link with a page that matters little and is not facing you is
  // not drawn (and the far side's links are drawn fainter still), the pages' names likewise below; yours (spokes) stay whole, and the
  // picked page's and the hovered page's links are always drawn
  const crowd = crowdOf(m.pages.length);
  const farK = 1 - 0.6 * crowd;
  const lit = (i: number) => !anyFocus || s.focus[i] === 1;
  // how much each page counts for the thinning right now: what it matters, or its facing you (a far-side page turned to the front counts whole)
  const counts: number[] = [];
  for (let i = 0; i < m.pages.length; i++) {
    const p = m.pages[i];
    counts.push(Math.max(matters(p), ss(0.35, 0.75, rot(t, p.x, p.y, p.z)[2])));
  }
  const picked = s.sel;
  const back = s.back;
  const kin: Frame["kin"] = [];
  // a globe being born: each connection arcs in as one stroke, its tip bright while it's drawn
  const heads: number[] = [];
  for (let k = 0; k < m.links.length; k++) {
    const l = m.links[k];
    const drawn = born ? linkAt(born.plan, k, born.t) : 1;
    if (drawn <= 0) continue;
    // the picked page's own links: their near side in its colour (kin), flowing out of it; the rest
    // of each (round the back) a faint line like any other
    if (picked >= 0 && (l.a === picked || l.b === picked) && s.selT > 0.02) {
      const out: number[] = [];
      addDots(l.pts, l.b === picked, "link", 0.5 * linesIn, out);
      kin.push({ from: picked, to: l.a === picked ? l.b : l.a, dots: out });
      continue;
    }
    const up = s.hover >= 0 && (l.a === s.hover || l.b === s.hover);
    const on = lit(l.a) && lit(l.b);
    // a dot carries less ink than a line, so these sit high: with the lines' ink (../palette EDGE) a front dot is 3:1 or better against the
    // space in both themes, a spoke (yours) a step above a link between two others, a hovered page's links the most
    // (a long link, round a good part of the globe, goes too: it is the tangle across the front)
    const keep = l.spoke
      ? 1
      : (1 - crowd * (1 - ss(0.35, 0.75, Math.min(counts[l.a], counts[l.b])))) * (1 - 0.85 * crowd * ss(0.9, 1.6, spanOf(m.pages[l.a], m.pages[l.b])));
    const base = up ? 1 : on ? (l.spoke ? 0.9 : 0.8 * keep) : 0.8 * keep - 0.5 * s.focusT;
    const tip = addDots(l.pts, false, up ? "hover" : l.spoke ? "spoke" : "link", base * back * linesIn, null, drawn);
    if (born && tip && drawn < 1 && tip[2] > -0.05) heads.push(tip[0], tip[1], Math.min(1, (1 - drawn) * 5) * depthOf(tip[2]));
  }

  // ── pages
  const all: NodeOut[] = [];
  for (let i = 0; i < m.pages.length; i++) {
    const p = m.pages[i];
    const [x, y, z] = rot(t, p.x, p.y, p.z);
    const sel = i === picked;
    const kin = picked >= 0 && !sel && m.kin[picked].indexOf(i) >= 0;
    // the first moment: each ring arrives a beat after the one inside it
    const arrive = ss(0.18 + 0.1 * p.ring, 0.5 + 0.1 * p.ring, rv);
    const recede = lit(i) ? 1 : 1 - 0.72 * s.focusT;
    const stepBack = sel || kin || p.you || picked < 0 ? 1 : back;
    // a globe being born: each disc pops in at its own moment (a spring), its name a beat after
    const pop = born ? popAt(born.plan, i, born.t) : null;
    const k =
      (0.62 + 0.38 * Math.max(0, z)) * near * (lit(i) ? 1 : 1 - 0.14 * s.focusT) * (sel ? 1 + 0.1 * s.selT : 1) * (0.85 + 0.15 * arrive) * (pop ? pop.s : 1);
    const r = p.r * k;
    // a page that matters little recedes, unless it is the pick, its kin or under the pointer (./weight)
    const dim = sel || kin || i === s.hover ? 1 : p.dim;
    const a = recede * stepBack * arrive * alpha * (pop ? pop.a : 1) * dim;
    const sx = cx + x * R;
    const sy = cy + y * R;
    // names come up as a page turns toward you (sooner when zoomed in; later for a page that matters little in a crowded globe, so
    // the front keeps the names that matter); cards once you're close. A name does not ride its disc's depth or weight down: it
    // comes in over a short turn (0.08 of depth) and then stays whole, the way a name on a map does
    const lab0 = Math.max(-0.1, 0.22 - 0.3 * (c.zoom - 1)) + 0.4 * crowd * (1 - matters(p));
    const facing = ss(lab0, lab0 + 0.08, z);
    const cardT = ss(1.55, 1.9, c.zoom) * ss(0.45, 0.65, z);
    const always = (sel || i === s.hover) && z > 0.02 ? 1 : 0;
    const named = Math.max(facing, always);
    const nameBack = sel || kin || p.you || picked < 0 ? 1 : Math.max(back, 0.62);
    const nameK = recede * nameBack * arrive * alpha * (pop ? pop.a : 1);
    const nameA = named * nameK * (1 - cardT) * (born ? nameAt(born.plan, i, born.t) : 1);
    const cardA = cardT * a;
    const lineH = look.line * text;
    let bw = p.lw + 8;
    let bh = lineH;
    if (cardT > 0.01) {
      bw = Math.min(CARD_MAX * text, Math.max(p.cw, p.rw) + CARD_PAD * 2);
      bh = (look.cardName + look.cardRole) * 1.3 * text + CARD_PAD * 1.4;
    }
    // a name or card at the stage's edge slides in to stay whole, never cut off
    const bx = Math.max(EDGE_PAD, Math.min(sx - bw / 2, c.w - EDGE_PAD - bw));
    all.push({ i, x: sx, y: sy, z, r, a, name: nameA, card: cardA, strong: sel, bx, by: sy + r + look.gap, bw, bh });
  }

  // names and cards: the most important first; a lower one fades by how much of it is covered
  const order = all.filter((n) => n.z > 0 && (n.name > 0.01 || n.card > 0.01));
  const arrived = born ? born.plan.pop : null;
  order.sort((p, q) => rank(q, picked, s.hover, m.you, arrived) - rank(p, picked, s.hover, m.you, arrived));
  const placed: NodeOut[] = [];
  for (const n of order) {
    let cover = 0;
    for (const o of placed) {
      const ox = Math.min(n.bx + n.bw, o.bx + o.bw) - Math.max(n.bx, o.bx);
      const oy = Math.min(n.by + n.bh, o.by + o.bh) - Math.max(n.by, o.by);
      if (ox > 0 && oy > 0) cover = Math.max(cover, ((ox * oy) / (n.bw * n.bh)) * Math.max(o.name, o.card) * 1.4);
    }
    const keep = 1 - ss(0.04, 0.3, cover);
    n.name *= keep;
    n.card *= keep;
    placed.push(n);
  }

  const backNodes: NodeOut[] = [];
  const frontNodes: NodeOut[] = [];
  for (const n of all) {
    if (n.z >= 0) frontNodes.push(n);
    else backNodes.push(n);
  }
  frontNodes.sort((p, q) => (p.strong ? 1 : 0) - (q.strong ? 1 : 0) || p.z - q.z);

  // ── the light from you to the pick
  let light: Frame["light"] = null;
  if (picked >= 0 && s.selT > 0.02 && s.light >= 0 && m.you >= 0 && picked !== m.you) {
    const l = m.links.find((q) => (q.a === m.you && q.b === picked) || (q.b === m.you && q.a === picked));
    if (l) light = { pts: path(l.pts, l.a === m.you), t: s.light };
  }

  // your glow breathes (held at its middle when still), and a ring leaves you on each breath
  const glow = s.t > 0 ? { breath: 0.5 - 0.5 * Math.cos((2 * Math.PI * s.t) / BREATH), ring: (s.t % BREATH) / BREATH } : { breath: 0.5, ring: -1 };

  // ── a globe being born: the sphere gathering round you, its meridians, your point of light, the light's pass
  let birth: BirthFrame | null = null;
  if (born) {
    const plan = born.plan;
    const bt = born.t;
    const wa = wireAlpha(plan, bt);
    // the points spiral in from far off to the sphere, each brightening as it comes (drawn as a line's dots)
    const w = plan.wire;
    for (let j = 0; j < w.length / 6; j++) {
      const e = wireAt(plan, j, bt);
      if (e <= 0) continue;
      const o = j * 6;
      const rad = w[o + 3] + (1 - w[o + 3]) * e;
      const sw = w[o + 4] * (1 - e);
      const cs = Math.cos(sw);
      const sn = Math.sin(sw);
      const wx = (w[o] * cs - w[o + 2] * sn) * rad;
      const wz = (w[o] * sn + w[o + 2] * cs) * rad;
      const [x, y, z] = rot(t, wx, w[o + 1] * rad, wz);
      const a = wa * Math.min(1, e * 2.5) * depthOf(z / rad);
      if (a > 0.004) runAt("wire", a, z < 0).pts.push(cx + x * R, cy + y * R);
    }
    // the meridians draw on, each split where it goes round the back (fainter there)
    const strokes: Stroke[] = [];
    for (let k = 0; k < plan.meridians.length; k++) {
      const drawn = meridianAt(plan, k, bt);
      if (drawn > 0) meridianStrokes(plan.meridians[k], drawn, t, cx, cy, R, wa, strokes);
    }
    // your point of light, where you are, giving way to your disc
    const sp = sparkAt(bt);
    let spark: BirthFrame["spark"] = null;
    if (sp.a > 0.004 && m.you >= 0) {
      const y = m.pages[m.you];
      const [x, yy] = rot(t, y.x, y.y, y.z);
      spark = { x: cx + x * R, y: cy + yy * R, reach: y.r * (0.6 + 1.9 * sp.k), a: sp.a };
    }
    birth = { strokes, spark, sheen: sheenAt(plan, bt), heads };
  }

  // past the stage's top or foot (zoomed in), the globe fades into the page there instead of being cut
  const edge = ss(0, 24, R * 1.04 - Math.min(cy, c.h - cy));
  // ── a small world's sphere (./quiet): the meridians whole, at a whisper, turned slowly about the poles on the ambient clock (you stay
  // at the front); never while a globe is being born, which draws its own
  let sphere: Frame["sphere"] = null;
  if (!born && m.quiet > 0.004) {
    const qt = turnOf(c.yaw + quietTurn(s.t), c.pitch);
    const strokes: Stroke[] = [];
    for (let k = 0; k < LINES.length; k++) meridianStrokes(LINES[k], 1, qt, cx, cy, R, m.quiet * linesIn, strokes);
    sphere = { strokes };
  }

  return { cx, cy, R, w: c.w, h: c.h, edge, zoom: c.zoom, alpha, stars, dots, back: backNodes, front: frontNodes, kin, light, glow, birth, sphere };

  /** A link's points on the stage, in the order asked (from `fromA`'s end), NaN where it's behind the globe. */
  function path(pts: readonly number[], fromA: boolean): number[] {
    const out: number[] = [];
    const n = pts.length / 3;
    for (let q = 0; q < n; q++) {
      const j = (fromA ? q : n - 1 - q) * 3;
      const [x, y, z] = rot(t, pts[j], pts[j + 1], pts[j + 2]);
      if (z < 0) out.push(NaN, NaN);
      else out.push(cx + x * R, cy + y * R);
    }
    return out;
  }
}
