/**
 * What the tab shows for a stretch of time: the facts learned in it, how they split by kind, the pages they touch (new ones first), the
 * sources they came from and how many are still waiting for the update. Worked out from the growth index's sorted lists (two binary searches
 * for the edges), so a pill or a picked bar costs the facts it holds and not the whole history.
 */

import type { KindKey } from "../growth/aggregate";
import { type GrowthIndex, lowerBound, type PageTouch, touchedPages } from "../growth/aggregate";
import type { TabFact } from "./pipeline";

export type Scope = {
  /** Newest first. */
  facts: readonly TabFact[];
  kinds: readonly { kind: KindKey; n: number }[];
  touched: readonly PageTouch[];
  fresh: readonly PageTouch[];
  top: readonly PageTouch[];
  sources: readonly { id: string; n: number; last: number }[];
  waiting: number;
};

function between(index: GrowthIndex, start: number, end: number): readonly TabFact[] {
  const from = lowerBound(index.times, start);
  const to = lowerBound(index.times, Math.min(end, index.now + 1));
  // the index is built from the tab's own facts (use-tab), so each one carries its state
  return index.facts.slice(from, Math.max(from, to)) as unknown as readonly TabFact[];
}

export function scopeOf(index: GrowthIndex, start: number, end: number): Scope {
  const inside = between(index, start, end);
  const kinds = new Map<KindKey, number>();
  const by = new Map<string, { n: number; last: number }>();
  let waiting = 0;
  for (const f of inside) {
    const kind: KindKey = f.sensitive || f.page === undefined ? "private" : f.page.kind;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (f.state === "waiting") waiting += 1;
    if (f.sourceId !== undefined) {
      const s = by.get(f.sourceId);
      by.set(f.sourceId, { n: (s?.n ?? 0) + 1, last: Math.max(s?.last ?? 0, f.at) });
    }
  }
  // the pages are counted where the growth screen counts them: a fact on two pages is on both
  const named = touchedPages(index, inside, start, end);
  const byCount = (a: PageTouch, b: PageTouch) => b.n - a.n || a.page.name.localeCompare(b.page.name);
  const touched = [...named.values()].sort((a, b) => (a.fresh === b.fresh ? byCount(a, b) : a.fresh ? -1 : 1));
  return {
    facts: [...inside].reverse(),
    kinds: [...kinds].map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n || (a.kind < b.kind ? -1 : 1)),
    touched,
    fresh: touched.filter((t) => t.fresh),
    top: [...named.values()].sort(byCount),
    sources: [...by].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.last - a.last),
    waiting,
  };
}
