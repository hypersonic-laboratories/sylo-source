/**
 * What the full-screen graph draws for the group picked: every page for none, else the pages of that group, and always yours (the centre the
 * rest hangs from). Pure, so the filter is tested without a screen.
 */
import type { FrontFact } from "../front/new-view";
import type { PageEntry } from "../pages/source";

export function fullGraphPages<G extends string>(
  pages: readonly PageEntry[],
  group: G | null,
  groupOf: (page: PageEntry) => G,
  you: string,
): readonly PageEntry[] {
  if (group === null) return pages;
  return pages.filter((p) => p.id === you || groupOf(p) === group);
}

/**
 * The facts the full-screen graph draws: every fact for no group; else the facts on the pages of that group (a fact on no page hangs from you and
 * stays only with no group picked).
 */
export function fullGraphFacts(facts: readonly FrontFact[], shown: readonly PageEntry[], group: string | null): readonly FrontFact[] {
  if (group === null) return facts;
  const ids = new Set(shown.map((p) => p.id));
  return facts.filter((f) => f.page !== undefined && !f.sensitive && ids.has(f.page.id));
}
