/**
 * What the growing graph is made of, worked out from pages alone (pure): a node per page, an edge per connection, and when each was born.
 *
 *   const g = growthOf(pages, { pageId, hops })     // scope: only that page's neighbourhood
 *   const when = replayTimes(g, 8000)               // each one's moment in a replay (s), by RANK, not by the calendar
 *
 * A page is born at the earliest line it holds (`lines[].at`), a connection at the later of its two pages. Real history spans months and an
 * import minutes, so a replay does not play the calendar: the births are put in order and spread evenly across the replay, with a gentle
 * ease so the first pages come one by one and the rest in a rush.
 *
 * Nodes come out in birth order (you, or the scoped page, first and always), so a node's index is also the order it appears in, and an edge's
 * born is never before its two ends'. Only a page's name, kind and weight leave this file: never a line's words.
 */
import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import { YOU } from "../types";

/** The most pages the graph draws; the rest are counted (`hidden`) and left out by weight. */
export const MAX_NODES = 1500;
/** What a page with no importance counts for: how much is said about it and how much it touches, from a fifth up to nine tenths. */
export function guessWeight(page: Pick<PageEntry, "lines" | "links">): number {
  return 0.2 + 0.7 * Math.min(1, (page.lines.length + page.links.length) / 14);
}

export type GrowNode = {
  id: string;
  kind: Kind;
  /** The name it is drawn under. */
  label: string;
  /** How much it matters, 0 to 1. */
  weight: number;
  /** When it was first noted (ms). */
  born: number;
  /** The centre of the graph: you, or the page a scope is round. */
  centre: boolean;
  /** A fine name: drawn only where the graph is zoomed in far enough to read it and it has room (a fact's), never one of the few always drawn. */
  fine?: boolean;
};

export type GrowEdge = { a: number; b: number; born: number };

export type Growth = {
  nodes: GrowNode[];
  edges: GrowEdge[];
  /** Pages left out for the cap. */
  hidden: number;
  /** Index by page id. */
  index: Map<string, number>;
};

export type GrowScope = { pageId: string; hops: number };

/** The earliest moment a page was written about (ms), or when it was last touched where it holds no line. */
export function bornOf(page: Pick<PageEntry, "lines" | "createdAt" | "at">): number {
  let first = Number.POSITIVE_INFINITY;
  for (const line of page.lines) if (Number.isFinite(line.at) && line.at > 0 && line.at < first) first = line.at;
  if (first !== Number.POSITIVE_INFINITY) return first;
  return page.createdAt ?? page.at ?? 0;
}

/** How much a page matters, 0 to 1: the importance set for it where there is one (0 to 100), else a guess from what it holds. */
export function weightOf(page: Pick<PageEntry, "id" | "importance" | "lines" | "links">): number {
  if (page.id === YOU) return 1;
  const v = page.importance;
  if (v === undefined || !Number.isFinite(v)) return guessWeight(page);
  return Math.max(0, Math.min(100, v)) / 100;
}

/** Every connected pair once, between pages that are both here. */
function pairs(pages: readonly Pick<PageEntry, "id" | "links">[], ids: ReadonlySet<string>): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const p of pages) {
    for (const l of p.links) {
      if (l.to === p.id || !ids.has(l.to) || !ids.has(p.id)) continue;
      const key = p.id < l.to ? `${p.id}|${l.to}` : `${l.to}|${p.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([p.id, l.to]);
    }
  }
  return out;
}

/** The ids within `hops` connections of `from`, never going through you (you are linked to nearly everyone). */
function neighbourhood(pages: readonly PageEntry[], from: string, hops: number): Set<string> {
  const adj = new Map<string, string[]>();
  for (const p of pages)
    for (const l of p.links) {
      if (l.to === p.id) continue;
      (adj.get(p.id) ?? adj.set(p.id, []).get(p.id))?.push(l.to);
      (adj.get(l.to) ?? adj.set(l.to, []).get(l.to))?.push(p.id);
    }
  const have = new Set(pages.map((p) => p.id));
  const seen = new Set<string>([from]);
  let edge = [from];
  for (let h = 0; h < hops; h++) {
    const next: string[] = [];
    for (const id of edge)
      for (const to of adj.get(id) ?? []) {
        if (seen.has(to) || !have.has(to)) continue;
        seen.add(to);
        // you are in the neighbourhood when a page is linked to you, but the walk does not go on through you
        if (to !== YOU) next.push(to);
      }
    edge = next;
  }
  return seen;
}

/**
 * `keep`: pages the cap never drops while there is room (the Importing view passes the pages the import made, so a big Mepedia's graph still grows
 * as they are born); the rest of the room goes to the heaviest.
 */
export function growthOf(pages: readonly PageEntry[], scope?: GrowScope, max: number = MAX_NODES, keep?: ReadonlySet<string>): Growth {
  let list = pages;
  let centreId: string = YOU;
  if (scope !== undefined && pages.some((p) => p.id === scope.pageId)) {
    const keep = neighbourhood(pages, scope.pageId, Math.max(0, scope.hops));
    list = pages.filter((p) => keep.has(p.id));
    centreId = scope.pageId;
  }
  const hasCentre = list.some((p) => p.id === centreId);
  const rest = list.filter((p) => p.id !== centreId);
  // the cap keeps the heaviest (ties by name, so the same pages every time)
  let kept = rest;
  let hidden = 0;
  const room = Math.max(0, max - (hasCentre ? 1 : 0));
  if (rest.length > room) {
    const byWeight = (a: PageEntry, b: PageEntry) => weightOf(b) - weightOf(a) || (a.id < b.id ? -1 : 1);
    const must =
      keep === undefined
        ? []
        : rest
            .filter((p) => keep.has(p.id))
            .sort(byWeight)
            .slice(0, room);
    const held = new Set(must.map((p) => p.id));
    kept = [
      ...must,
      ...rest
        .filter((p) => !held.has(p.id))
        .sort(byWeight)
        .slice(0, room - must.length),
    ];
    hidden = rest.length - room;
  }
  const born = new Map<string, number>(kept.map((p) => [p.id, bornOf(p)]));
  const ordered = [...kept].sort((a, b) => (born.get(a.id) as number) - (born.get(b.id) as number) || (a.id < b.id ? -1 : 1));
  const centre = list.find((p) => p.id === centreId);
  const first = ordered.length > 0 ? (born.get(ordered[0].id) as number) : 0;
  const nodes: GrowNode[] = [];
  if (centre !== undefined) nodes.push(nodeOf(centre, first, true));
  for (const p of ordered) nodes.push(nodeOf(p, born.get(p.id) as number, false));
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const ids = new Set(index.keys());
  const edges: GrowEdge[] = [];
  for (const [x, y] of pairs(list, ids)) {
    const a = index.get(x) as number;
    const b = index.get(y) as number;
    edges.push({ a: Math.min(a, b), b: Math.max(a, b), born: Math.max(nodes[a].born, nodes[b].born) });
  }
  // by birth, then by the later end: an edge is never listed before the node that completes it
  edges.sort((p, q) => p.born - q.born || p.b - q.b || p.a - q.a);
  return { nodes, edges, hidden, index };
}

function nodeOf(p: PageEntry, born: number, centre: boolean): GrowNode {
  return { id: p.id, kind: p.kind, label: p.short ?? p.name, weight: weightOf(p), born, centre };
}

/** A gentle ease in and out of a 0..1 clock, mixed with the straight line so no stretch of a replay is dead. */
export function eased(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const s = c * c * (3 - 2 * c);
  return 0.55 * c + 0.45 * s;
}

/** The lead-in and the tail of a replay (s): the centre alone for a moment, and the settled graph to look at. */
export const LEAD = 0.5;
export const TAIL = 1.2;

export type Times = {
  /** Each node's moment (s), in node order. */
  node: number[];
  /** Each edge's moment (s): its later end's, and a beat after. */
  edge: number[];
  /** The whole replay (s). */
  total: number;
};

/**
 * When each node and edge is born in a replay of `durationMs`, by rank. Pages born together share a moment's order (their index); the
 * centre is there from the start.
 */
export function replayTimes(g: Growth, durationMs: number): Times {
  const total = Math.max(1, durationMs / 1000);
  const span = Math.max(0.5, total - LEAD - TAIL);
  const n = g.nodes.length;
  const node = g.nodes.map((_, i) => {
    if (i === 0 && g.nodes[0].centre) return 0;
    const first = g.nodes[0].centre ? 1 : 0;
    const k = i - first;
    const count = Math.max(1, n - first - 1);
    return LEAD + span * eased(count === 0 ? 0 : k / count);
  });
  const edge = g.edges.map((e) => Math.max(node[e.a], node[e.b]) + 0.12);
  return { node, edge, total };
}
