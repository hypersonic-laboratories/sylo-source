/**
 * What the JS thread sends the simulation: only what changed. `makeFeed()` remembers what the simulation already holds (page ids in the
 * order they were sent, the connections between them) and turns each new `Growth` (./growth) into a `Load` (./force) of just the pages,
 * connections and weights that are new. The simulation, which lives on the UI thread, never gets the whole list per frame, and the JS
 * thread never touches a frame.
 *
 *   const feed = makeFeed();
 *   const load = feed.next(growth, { mode: "live", reduced, durationMs }, key);    // null where nothing changed
 *   feed.indexOf(id)                                                                 // a page's place in the simulation
 *
 * A change of `key` (the mode, the scope, a restarted replay) or a page that went away starts again with a `reset`.
 */
import { textWidth } from "../globe/nodes";
import type { Kind } from "../types";

import { emptyLoad, type Load } from "./force";
import { type Growth, replayTimes } from "./growth";

/** The ten kinds, in the order the simulation numbers them. */
export const KIND_ORDER: readonly Kind[] = ["person", "pet", "org", "project", "place", "event", "decision", "concept", "work", "interest"];
const KIND_AT: Record<Kind, number> = Object.fromEntries(KIND_ORDER.map((k, i) => [k, i])) as Record<Kind, number>;

/** Pages that carry a name: the most important few, and the centre. */
export const LABELS = 12;
/** The name's size (pt), the width of which the label is set by. */
export const LABEL_SIZE = 11;

/** The words under a page on the graph: a long name is cut at a word, so no name is wider than a phone's stage. */
export const LABEL_MAX = 24;
export function labelWords(name: string): string {
  if (name.length <= LABEL_MAX) return name;
  const cut = name.slice(0, LABEL_MAX - 1);
  const word = cut.lastIndexOf(" ");
  return `${(word > 8 ? cut.slice(0, word) : cut).trimEnd()}…`;
}

export type FeedOptions = {
  mode: "live" | "playback";
  durationMs: number;
  reduced: boolean;
  /** The picked page: its name is drawn as well. */
  selected?: string | null;
};

export type Feed = {
  next(g: Growth, o: FeedOptions, key: string): Load | null;
  indexOf(id: string): number;
  idAt(i: number): string | undefined;
  /** How many pages the simulation holds. */
  size(): number;
};

export function makeFeed(): Feed {
  let key = "";
  let ids: string[] = [];
  let at = new Map<string, number>();
  let weights: number[] = [];
  let edges = new Set<string>();
  let labelKey = "";
  let fineKey = "";
  let started = false;

  const next = (g: Growth, o: FeedOptions, nextKey: string): Load | null => {
    const gone = ids.some((id) => !g.index.has(id));
    const reset = !started || nextKey !== key || gone || (o.mode === "playback" && changedFor(g));
    const load = emptyLoad();
    if (reset) {
      key = nextKey;
      ids = [];
      at = new Map();
      weights = [];
      edges = new Set();
      labelKey = "";
      fineKey = "";
      load.reset = true;
    }
    const first = !started || reset;
    started = true;
    // a replay knows when each page is born; a live graph shows what it has at once and lets what arrives enter one by one
    const times = o.mode === "playback" ? replayTimes(g, o.durationMs) : null;
    const warm = o.mode === "live" && first;
    g.nodes.forEach((node, gi) => {
      const have = at.get(node.id);
      if (have !== undefined) {
        if (weights[have] !== node.weight) {
          load.patch.push(have, node.weight);
          weights[have] = node.weight;
        }
        return;
      }
      at.set(node.id, ids.length);
      ids.push(node.id);
      weights.push(node.weight);
      load.nodes.push(KIND_AT[node.kind] ?? 0, node.weight, times === null ? -1 : times.node[gi], node.centre ? 1 : 0);
    });
    for (const e of g.edges) {
      const a = at.get(g.nodes[e.a].id);
      const b = at.get(g.nodes[e.b].id);
      if (a === undefined || b === undefined) continue;
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (edges.has(k)) continue;
      edges.add(k);
      load.edges.push(a, b);
    }
    // the few names drawn: by weight, the centre always
    const ranked = g.nodes
      .map((n, gi) => ({ n, gi }))
      .filter(({ n }) => n.fine !== true)
      .sort((p, q) => (q.n.centre ? 1 : 0) - (p.n.centre ? 1 : 0) || q.n.weight - p.n.weight || p.gi - q.gi)
      .slice(0, LABELS);
    const picked = o.selected === null || o.selected === undefined ? undefined : g.index.get(o.selected);
    if (picked !== undefined && !ranked.some((r) => r.gi === picked)) ranked.push({ n: g.nodes[picked], gi: picked });
    const nextLabels = ranked.map(({ n }) => `${n.id}:${n.label}`).join("|");
    if (nextLabels !== labelKey) {
      labelKey = nextLabels;
      load.labels = ranked.map(({ n }) => {
        const text = labelWords(n.label);
        return { i: at.get(n.id) as number, text, w: textWidth(text, LABEL_SIZE) };
      });
    }
    // fine names (a fact's), newest first; drawn only where zoomed in and clear of the rest (./batches)
    const fine = g.nodes
      .map((n, gi) => ({ n, gi }))
      .filter(({ n }) => n.fine === true && n.label !== "")
      .sort((p, q) => q.n.born - p.n.born || p.gi - q.gi);
    const nextFine = fine.map(({ n }) => `${n.id}:${n.label}`).join("|");
    if (nextFine !== fineKey) {
      fineKey = nextFine;
      load.fine = fine.map(({ n }) => ({ i: at.get(n.id) as number, text: n.label, w: textWidth(n.label, LABEL_SIZE) }));
    }
    load.warm = warm;
    load.reduced = o.reduced;
    // reduced motion: the layout is worked out first and pages only appear (a replay at their times)
    load.settle = o.reduced;
    if (!reset && load.nodes.length === 0 && load.edges.length === 0 && load.patch.length === 0 && load.labels === null && load.fine === null) return null;
    return load;
  };

  /** Whether a replay's pages or connections are not the ones it began with (then it begins again). */
  const changedFor = (g: Growth): boolean => {
    if (g.nodes.length !== ids.length) return true;
    return g.edges.length !== edges.size;
  };

  return {
    next,
    indexOf: (id) => at.get(id) ?? -1,
    idAt: (i) => ids[i],
    size: () => ids.length,
  };
}
