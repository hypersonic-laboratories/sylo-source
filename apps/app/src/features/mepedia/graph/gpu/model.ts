/**
 * What the GPU graph is sent: the growth (./growth) as plain numbers and strings, so it crosses to a web view as JSON and the stage (./stage)
 * turns it into the arrays the video card takes. Pure, so it is tested without a screen.
 *
 *   const load = gpuLoadOf(growth);     // ids, a few numbers a node, two a connection, the names the graph may draw
 *
 * Nothing here knows the card or a canvas: a node is its page's id, its kind, its weight and two flags.
 */
import { KIND_ORDER, labelWords } from "../feed";
import { radiusOf } from "../force";
import type { Growth } from "../growth";

/** The most nodes the GPU graph draws (a pod past this keeps the heaviest, as the pages graph does). */
export const GPU_MAX_NODES = 24000;

/** The most facts the GPU graph draws on top of the pages (a very large pod keeps the newest). */
export const GPU_MAX_FACTS = 20000;

/** The pages whose names are always on: the heaviest few, and you. */
export const GPU_NAMES = 12;

export type GpuLoad = {
  /** A node's page id (or fact node id), in the order of every array below. */
  ids: string[];
  /** Per node: kind index (`KIND_ORDER`), weight in thousandths, flags (1: the centre, 2: a fine name, a fact's). */
  nodes: number[];
  /** Per connection: the two node indices. */
  edges: number[];
  /** The few names always on, heaviest first with the centre first: [node, text]. */
  names: [number, string][];
  /** The fine names (a fact's), newest first: [node, text]. Drawn only where zoomed in, and only where there is room. */
  fine: [number, string][];
};

const KIND_AT: Record<string, number> = Object.fromEntries(KIND_ORDER.map((k, i) => [k, i]));

/** The growth as a load. A page's weight is kept to the thousandth: nothing finer shows. */
export function gpuLoadOf(g: Growth): GpuLoad {
  const n = g.nodes.length;
  const ids = new Array<string>(n);
  const nodes = new Array<number>(n * 3);
  for (let i = 0; i < n; i++) {
    const node = g.nodes[i];
    ids[i] = node.id;
    nodes[i * 3] = KIND_AT[node.kind] ?? 0;
    nodes[i * 3 + 1] = Math.round(Math.max(0, Math.min(1, node.weight)) * 1000);
    nodes[i * 3 + 2] = (node.centre ? 1 : 0) | (node.fine === true ? 2 : 0);
  }
  const edges = new Array<number>(g.edges.length * 2);
  g.edges.forEach((e, k) => {
    edges[k * 2] = e.a;
    edges[k * 2 + 1] = e.b;
  });
  // the few names: the centre, then by weight (ties by position, so it is the same every time)
  const ranked: number[] = [];
  for (let i = 0; i < n; i++) if (g.nodes[i].fine !== true) ranked.push(i);
  ranked.sort((p, q) => (g.nodes[q].centre ? 1 : 0) - (g.nodes[p].centre ? 1 : 0) || g.nodes[q].weight - g.nodes[p].weight || p - q);
  const names = ranked.slice(0, GPU_NAMES).map((i): [number, string] => [i, labelWords(g.nodes[i].label)]);
  // fine names, newest first
  const fineIdx: number[] = [];
  for (let i = 0; i < n; i++) if (g.nodes[i].fine === true && g.nodes[i].label !== "") fineIdx.push(i);
  fineIdx.sort((p, q) => g.nodes[q].born - g.nodes[p].born || p - q);
  const fine = fineIdx.map((i): [number, string] => [i, g.nodes[i].label]);
  return { ids, nodes, edges, names, fine };
}

/**
 * With reduced motion the graph is drawn once it has settled, never while it moves. The layout cools slowly (a minute or more in all), so
 * the picture is shown after this long (ms) at most and the layout is held where it is: a person who asked for no motion gets a still graph
 * in seconds, and never a blank stage.
 */
export const REDUCED_REVEAL_MS = 2500;

/** What a change of load does to the picture: `hide` it until it has settled, and show it after `afterMs` whatever the layout has done. */
export function revealPlan(reduced: boolean): { hide: boolean; afterMs: number } {
  return reduced ? { hide: true, afterMs: REDUCED_REVEAL_MS } : { hide: false, afterMs: 0 };
}

/**
 * How much smaller every disc is drawn as the graph grows: a few thousand pages at the pages graph's own size are a solid mass, and the
 * layout is no longer readable. 1 to 1,500 nodes, then falling with the square root of the crowd down to a third.
 */
export function sizeScale(nodes: number): number {
  return nodes <= 1500 ? 1 : Math.max(0.34, Math.sqrt(1500 / nodes));
}

/** A disc's radius at life size (pt), by weight: the pages graph's own (./force `radiusOf`). */
export function discRadius(weightThousandths: number, centre: boolean): number {
  return radiusOf(weightThousandths / 1000, centre);
}

/** The room the layout asks for (space units): large, so a layout of tens of thousands never meets the edge. */
export const GPU_SPACE = 8192;

/**
 * The room to ask for on a card whose textures reach `maxTexture` px. Cosmos halves a room that is not under that; a layout started in the middle of
 * the room asked for then sits in the corner of the room it got, and drifts across it as it settles, with the camera chasing it.
 */
export function spaceFor(maxTexture: number): number {
  if (!Number.isFinite(maxTexture) || maxTexture <= 2) return GPU_SPACE;
  return Math.min(GPU_SPACE, maxTexture / 2);
}

/**
 * Where each node starts in the layout. Nodes that were in the last load keep the place they had (`before`: id to x, y); a new node starts
 * beside a node it is connected to that already has a place, else near the middle, so a filter or a change of view is a settling and never a
 * jump. `spread` is how far from the middle a lone node may start (space units); `rand` is a 0..1 source, so a layout is the same every time.
 */
export function startPositions(
  load: GpuLoad,
  before: ReadonlyMap<string, readonly [number, number]>,
  middle: readonly [number, number],
  spread: number,
  rand: () => number,
): Float32Array {
  const n = load.ids.length;
  const out = new Float32Array(n * 2);
  const have = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = before.get(load.ids[i]);
    if (p !== undefined) {
      out[i * 2] = p[0];
      out[i * 2 + 1] = p[1];
      have[i] = 1;
    }
  }
  // neighbours, by a pass over the connections: for each node, one that has a place
  const near = new Int32Array(n).fill(-1);
  for (let k = 0; k < load.edges.length; k += 2) {
    const a = load.edges[k];
    const b = load.edges[k + 1];
    if (have[a] === 1 && near[b] < 0) near[b] = a;
    if (have[b] === 1 && near[a] < 0) near[a] = b;
  }
  const ring = spread * 0.08;
  for (let i = 0; i < n; i++) {
    if (have[i] === 1) continue;
    const ang = rand() * Math.PI * 2;
    const nb = near[i];
    if (nb >= 0) {
      const d = ring * (0.5 + rand());
      out[i * 2] = out[nb * 2] + Math.cos(ang) * d;
      out[i * 2 + 1] = out[nb * 2 + 1] + Math.sin(ang) * d;
    } else {
      const d = Math.sqrt(rand()) * spread;
      out[i * 2] = middle[0] + Math.cos(ang) * d;
      out[i * 2 + 1] = middle[1] + Math.sin(ang) * d;
    }
  }
  return out;
}

/** A seeded 0..1 source (mulberry32), for `startPositions`. */
export function seeded(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Each connection's pull: a connection that ends at a hub is weaker (d3's own rule, 1 / the smaller end's degree), so a page that touches
 * everything does not drag all of them in. Strength is for `setLinkStrength`.
 */
export function linkStrengths(load: GpuLoad): Float32Array {
  const n = load.ids.length;
  const deg = new Int32Array(n);
  for (let k = 0; k < load.edges.length; k++) deg[load.edges[k]]++;
  const out = new Float32Array(load.edges.length / 2);
  for (let k = 0; k < out.length; k++) {
    const a = deg[load.edges[k * 2]];
    const b = deg[load.edges[k * 2 + 1]];
    out[k] = 1 / Math.max(1, Math.min(a, b));
  }
  return out;
}

/**
 * A short word that changes when what the load draws changes (the pages, their kinds and weights, the connections, the names), so the page is
 * asked for a new load only then: a list of pages that is new but alike costs this and no more. FNV-1a over the load's own numbers and ids.
 */
export function loadKeyOf(load: GpuLoad): string {
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
  };
  for (const id of load.ids) {
    for (let i = 0; i < id.length; i++) mix(id.charCodeAt(i));
    mix(0x7fff);
  }
  for (const v of load.nodes) mix(v);
  for (const v of load.edges) mix(v);
  for (const [i, text] of load.names) {
    mix(i);
    for (let k = 0; k < text.length; k++) mix(text.charCodeAt(k));
  }
  for (const [i, text] of load.fine) {
    mix(i);
    for (let k = 0; k < text.length; k++) mix(text.charCodeAt(k));
  }
  return `${load.ids.length}.${load.edges.length / 2}.${(h >>> 0).toString(36)}`;
}

/** A box in layout units: [left, top, right, bottom]. */
export type Box = readonly [number, number, number, number];

/** The box round every placed node (`positions` as x, y pairs; a removed node is NaN), or null when none is placed. */
export function boxOf(positions: ArrayLike<number>): Box | null {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const x = positions[i];
    const y = positions[i + 1];
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x0 <= x1 ? [x0, y0, x1, y1] : null;
}

/**
 * What the camera leaves clear round the graph (a share of the stage, each side): a disc and its name sit on a node at the edge of the box, so
 * the nodes are kept off the screen's edge by more than a disc and half a name.
 */
export const FRAME_PAD = 0.08;

/**
 * The least room (layout units) the camera frames, each way. Two or three pages settle a few units apart, and a camera that fitted that box blew it
 * up to the width of the screen: the pair sat at the two edges and every unit the layout drifted while it settled was a hundred pixels.
 */
export const FRAME_MIN_SPAN = 20;

/** The room to frame for a box of nodes: the box, grown about its middle to at least `FRAME_MIN_SPAN` each way. */
export function framedBox(box: Box): Box {
  const grow = (lo: number, hi: number): [number, number] => {
    const short = FRAME_MIN_SPAN - (hi - lo);
    return short > 0 ? [lo - short / 2, hi + short / 2] : [lo, hi];
  };
  const [x0, x1] = grow(box[0], box[2]);
  const [y0, y1] = grow(box[1], box[3]);
  return [x0, y0, x1, y1];
}

/**
 * How far (a share of the framed box's longer side) the graph may reach past the frame (its middle half as far), and how small it may become,
 * before the camera re-frames it.
 */
export const FRAME_SLACK = 0.06;
export const FRAME_SHRINK = 0.8;

/**
 * Whether the camera following a settling layout should frame `now` again, having last framed `framed`. A layout still moving wobbles about its
 * place; a camera that fitted every wobble zoomed in and out with it. So it re-frames only when the graph has outgrown the frame or moved its
 * middle by more than `FRAME_SLACK`, or both its sides have fallen under `FRAME_SHRINK` of it: a wobble inside those bounds leaves the camera still.
 */
export function needsFraming(framed: Box | null, now: Box | null): boolean {
  if (now === null) return false;
  if (framed === null) return true;
  const w = Math.max(framed[2] - framed[0], 1);
  const h = Math.max(framed[3] - framed[1], 1);
  const slack = FRAME_SLACK * Math.max(w, h);
  if (now[0] < framed[0] - slack || now[1] < framed[1] - slack || now[2] > framed[2] + slack || now[3] > framed[3] + slack) return true;
  // the middle is held closer than the edges: a graph a little off the middle of the screen reads as unfinished
  if (Math.abs(now[0] + now[2] - framed[0] - framed[2]) > slack || Math.abs(now[1] + now[3] - framed[1] - framed[3]) > slack) return true;
  return now[2] - now[0] < FRAME_SHRINK * w && now[3] - now[1] < FRAME_SHRINK * h;
}
