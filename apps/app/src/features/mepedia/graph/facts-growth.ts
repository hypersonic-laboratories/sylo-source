/**
 * The graph's other view: every fact is a node. Worked out from the pages and facts alone (pure), as a `Growth` the same pipeline draws
 * (./feed, ./force), so a fact is one more small disc on the same simulation:
 *
 *   const g = factsGrowthOf(pages, facts, now)     // you at the centre, the pages as the larger hubs, a disc a fact
 *
 * A fact hangs from the page it is on and takes that page's kind for its colour; a fact on no page (kept, or about you) hangs from you. A
 * sensitive fact is a disc like any other and names nothing: its kind is the neutral one and it carries no words. Pages keep the
 * connections the pages graph draws, so the shape of what you know is still there under the facts.
 *
 * A fact carries its words as a fine name: the graph draws them only where it is zoomed in far enough to read and the name has room, so
 * the whole view stays a picture of shape until you come close. A sensitive fact has no name at all.
 */
import type { FrontFact } from "../front/new-view";
import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import { YOU } from "../types";
import { labelWords } from "./feed";
import { type GrowEdge, type GrowNode, type Growth, growthOf, MAX_NODES } from "./growth";

/** A fact's weight: small, so its disc is the smallest and its name is never one of the few drawn. */
export const FACT_WEIGHT = 0.04;

/** The most facts the graph draws (a very large pod keeps the newest), on top of the pages. */
export const MAX_FACTS = 1400;

/** The kind a fact with no page is drawn in. */
export const KEPT_KIND: Kind = "concept";

/** A fact's node id: never a page's. */
export const factNodeId = (key: string): string => `fact:${key}`;

export function isFactNode(id: string): boolean {
  return id.startsWith("fact:");
}

/** A fact's words as the one line drawn under its disc: whitespace folded, cut at a word. */
export function fineName(text: string): string {
  return labelWords(text.replace(/\s+/g, " ").trim());
}

export function factsGrowthOf(pages: readonly PageEntry[], facts: readonly FrontFact[], max: number = MAX_NODES, maxFacts: number = MAX_FACTS): Growth {
  const base = growthOf(pages, undefined, Math.max(1, max - Math.min(facts.length, maxFacts)));
  const nodes: GrowNode[] = [...base.nodes];
  const index = new Map(base.index);
  const edges: GrowEdge[] = [...base.edges];
  const centre = base.index.get(YOU);
  // the newest facts when there are more than the graph draws
  const list = facts.length > maxFacts ? [...facts].sort((a, b) => b.at - a.at).slice(0, maxFacts) : facts;
  const ordered = [...list].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
  for (const fact of ordered) {
    const id = factNodeId(fact.key);
    if (index.has(id)) continue;
    const page = fact.sensitive || fact.page === undefined ? undefined : base.index.get(fact.page.id);
    const host = page ?? centre;
    const kind = fact.sensitive ? KEPT_KIND : (fact.page?.kind ?? KEPT_KIND);
    const born = Math.max(fact.at, host === undefined ? 0 : nodes[host].born);
    const at = nodes.length;
    nodes.push({ id, kind, label: fact.sensitive ? "" : fineName(fact.text), weight: FACT_WEIGHT, born, centre: false, fine: true });
    index.set(id, at);
    if (host !== undefined) edges.push({ a: Math.min(host, at), b: Math.max(host, at), born });
  }
  edges.sort((p, q) => p.born - q.born || p.b - q.b || p.a - q.a);
  return { nodes, edges, hidden: base.hidden + Math.max(0, facts.length - list.length), index };
}
