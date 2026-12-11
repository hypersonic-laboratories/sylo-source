/**
 * Where each page sits on the globe. Computed once per set of pages (never per frame, never per
 * window size): a page's place is part of your world, so it doesn't move when a window is resized.
 *
 *   const at = placeOnGlobe(pages, links)   // Map<id, unit vector>
 *
 * You sit at the front of the globe at rest (0, 0, 1): the map's promise kept (you in the middle,
 * your closest around you, at a glance) and the centre a turn of the globe always returns to.
 * Closeness becomes distance over the surface: the inner ring a third of the way to the horizon, the
 * second near it, everyone and everything else round the far side, so turning the globe is how you
 * reach the outer parts of your life, and the far side of your world holds what's farthest from it.
 * The far side has two bands (eleven pages on one would crowd), alternating round the circle; a far side of more than fourteen
 * pages takes three bands, and of more than twenty-eight four, nearer the far pole, so a world of sixty spreads over the far side
 * instead of crowding two circles (`farBands`).
 *
 * Order round each ring is LifeMap's (layout.ts): the inner ring as a chain that keeps related pages side
 * by side, each outer page aimed at the middle of what it's linked to further in, the loose ones in
 * the widest gaps; then each ring spreads until no two names touch at the globe's reference size.
 * Seeded, not random: the same pages always make the same globe.
 */
import { seeded, type V3 } from "./sphere";

/** How far from you each ring sits (rad from the front): 33°, 66°, then two bands round the far side. */
export const RING_THETA = [0, 0.58, 1.16, 1.9, 2.42] as const;

/**
 * The far side's bands for `count` pages there (rad from the front): the two of `RING_THETA` up to fourteen (the sample world has
 * eleven), three up to twenty-eight, four past that. Each band holds every second, third or fourth page round the circle.
 */
export function farBands(count: number): readonly number[] {
  if (count <= 14) return [RING_THETA[3], RING_THETA[4]];
  if (count <= 28) return [1.8, 2.15, 2.5];
  return [1.7, 1.98, 2.26, 2.54];
}
/** The radius (pt) the rings are spread for: a phone's globe (names fit it, and every larger globe). */
const R_REF = 170;
/** pt kept clear between two names on a ring. */
const GAP = 10;
/** Where the inner ring starts: the top-left, so the first (closest) page reads first. */
const START = -Math.PI * 0.75;
const TAU = Math.PI * 2;

export type PlaceNode = { id: string; ring: 0 | 1 | 2 | 3; w: number };
export type PlaceLink = { a: string; b: string };

export function placeOnGlobe(nodes: readonly PlaceNode[], links: readonly PlaceLink[]): Map<string, V3> {
  const near = new Map<string, Set<string>>(nodes.map((n) => [n.id, new Set()]));
  for (const l of links) {
    near.get(l.a)?.add(l.b);
    near.get(l.b)?.add(l.a);
  }
  const ringOf = new Map(nodes.map((n) => [n.id, n.ring]));
  // a page's direction round you (screen angle at rest: 0 is right, y down)
  const angle = new Map<string, number>();
  const placedKin = (id: string) => [...(near.get(id) ?? [])].filter((x) => angle.has(x) && ringOf.get(x) !== 0);

  // ring 1: a chain that keeps related pages side by side (the most linked first, then its kin)
  const inner = nodes.filter((n) => n.ring === 1);
  const left = new Set(inner.map((n) => n.id));
  const order: PlaceNode[] = [];
  const weight = (id: string) => [...(near.get(id) ?? [])].length;
  while (left.size) {
    const last = order[order.length - 1];
    const pool = inner.filter((n) => left.has(n.id));
    const kin = last ? pool.filter((n) => near.get(last.id)?.has(n.id)) : [];
    const next = (kin.length ? kin : pool).reduce((best, n) => (weight(n.id) > weight(best.id) ? n : best));
    order.push(next);
    left.delete(next.id);
  }
  order.forEach((n, i) => angle.set(n.id, START + (TAU * i) / Math.max(1, order.length)));
  spread(inner, angle, R_REF * Math.sin(RING_THETA[1]));

  // where a far side too full to spread by names was laid out evenly: each page's slot round it (`evenly`)
  let slots: Map<string, number> | undefined;

  // rings 2 and 3: aim at the mean direction of what each is linked to further in (or already placed
  // on its own ring, so a chain like Montreal → Air Canada follows its head); the rest take the widest gaps
  for (const r of [2, 3] as const) {
    const todo = nodes.filter((n) => n.ring === r);
    const loose: PlaceNode[] = [];
    while (todo.length) {
      todo.sort((a, b) => placedKin(b.id).length - placedKin(a.id).length);
      const n = todo.shift()!;
      const kin = placedKin(n.id);
      if (kin.length) angle.set(n.id, circularMean(kin.map((x) => angle.get(x)!)));
      else loose.push(n);
    }
    for (const n of loose) angle.set(n.id, widestGap(nodes.filter((m) => m.ring === r && angle.has(m.id)).map((m) => angle.get(m.id)!)));
    // the far side's bands: neighbours alternate, so each of two bands holds every other page and needs
    // half the room a single band would (a third with three bands, a quarter with four)
    const ring = nodes.filter((n) => n.ring === r);
    // a far side of more than two bands holds more pages than spreading by names can part: they keep the
    // order their aims give them, evenly round the circle, so no two discs meet on any band
    if (r === 3 && farBands(ring.length).length > 2) slots = evenly(ring, angle, farBands(ring.length).length);
    else spread(ring, angle, R_REF * Math.sin(RING_THETA[2]) * (r === 3 ? farBands(ring.length).length : 1));
  }

  // the far side: alternate bands in order round the circle
  const band = new Map<string, number>();
  const far = nodes.filter((n) => n.ring === 3).sort((a, b) => norm(angle.get(a.id)!) - norm(angle.get(b.id)!));
  const bands = farBands(far.length);
  far.forEach((n, i) => band.set(n.id, bands[(slots?.get(n.id) ?? i) % bands.length]!));

  const out = new Map<string, V3>();
  for (const n of nodes) {
    if (n.ring === 0) {
      out.set(n.id, { x: 0, y: 0, z: 1 });
      continue;
    }
    // a little seeded scatter, so the rings read as places, not circles drawn with a compass
    const theta = (n.ring === 3 ? band.get(n.id)! : RING_THETA[n.ring]) + (seeded(n.id, 7) - 0.5) * 0.09;
    const a = angle.get(n.id) ?? 0;
    out.set(n.id, { x: Math.sin(theta) * Math.cos(a), y: Math.sin(theta) * Math.sin(a), z: Math.cos(theta) });
  }
  return out;
}

/**
 * Evenly round the circle, in the order of each page's aim, from the first page's aim; each page's slot comes back. There are as
 * many slots as fill every band alike (the bands take slots in turn), so where the circle closes two neighbours never share a band.
 */
function evenly(ring: readonly PlaceNode[], angle: Map<string, number>, bands: number): Map<string, number> {
  const s = [...ring].sort((a, b) => norm(angle.get(a.id)!) - norm(angle.get(b.id)!) || (a.id < b.id ? -1 : 1));
  const from = angle.get(s[0]!.id)!;
  const count = Math.ceil(s.length / bands) * bands;
  const slots = new Map<string, number>();
  s.forEach((n, i) => {
    angle.set(n.id, from + (TAU * i) / count);
    slots.set(n.id, i);
  });
  return slots;
}

/** The mean of angles on a circle (350° and 10° average to 0°, not 180°). */
function circularMean(as: number[]): number {
  const x = as.reduce((s, a) => s + Math.cos(a), 0);
  const y = as.reduce((s, a) => s + Math.sin(a), 0);
  return Math.atan2(y, x);
}

const norm = (a: number) => ((a % TAU) + TAU) % TAU;

/** The middle of the widest empty arc between the given angles. */
function widestGap(as: number[]): number {
  if (!as.length) return START;
  const s = as.map(norm).sort((a, b) => a - b);
  let best = -1;
  let at = s[0];
  for (let i = 0; i < s.length; i++) {
    const a = s[i];
    const b = i + 1 < s.length ? s[i + 1] : s[0] + TAU;
    if (b - a > best) {
      best = b - a;
      at = a + (b - a) / 2;
    }
  }
  return at;
}

/**
 * Spread one ring until neighbours are at least a name apart (the arc each needs at this radius),
 * each page staying as near its aim as the room allows (LifeMap's layout.ts, on the globe's rings).
 */
function spread(ring: readonly PlaceNode[], angle: Map<string, number>, radius: number) {
  if (ring.length < 2 || radius <= 0) return;
  const aim = new Map(ring.map((n) => [n.id, angle.get(n.id) ?? 0]));
  const total = ring.reduce((s, n) => s + n.w + GAP, 0) / radius;
  const fit = Math.min(1, TAU / total);
  const need = (a: PlaceNode, b: PlaceNode) => ((a.w / 2 + b.w / 2 + GAP) / radius) * fit;
  for (let round = 0; round < 240; round++) {
    const s = [...ring].sort((a, b) => norm(angle.get(a.id)!) - norm(angle.get(b.id)!));
    let moved = false;
    for (let i = 0; i < s.length; i++) {
      const a = s[i];
      const b = s[(i + 1) % s.length];
      const d = norm(angle.get(b.id)! - angle.get(a.id)!);
      const want = need(a, b);
      if (d >= want - 1e-4) continue;
      const push = (want - d) / 2;
      angle.set(a.id, angle.get(a.id)! - push);
      angle.set(b.id, angle.get(b.id)! + push);
      moved = true;
    }
    for (const n of ring) {
      const delta = Math.atan2(Math.sin(aim.get(n.id)! - angle.get(n.id)!), Math.cos(aim.get(n.id)! - angle.get(n.id)!));
      angle.set(n.id, angle.get(n.id)! + delta * 0.02);
    }
    if (!moved && round > 10) break;
  }
}
