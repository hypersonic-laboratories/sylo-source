// The tab's scope counts a stretch of time's pages the way the growth screen does: a fact on two pages is on both, and a page is new when it was born in the stretch,
// whichever page its first fact was filed on first. The year, the tab and the bar's tooltip said 5, 5 and 7 pages of one import.
import { describe, expect, it } from "vitest";

import { buildIndex, statsOf } from "../growth/aggregate";
import { periodAt } from "../growth/periods";
import type { PageEntry } from "../pages/source";
import type { TabFact } from "./pipeline";
import { scopeOf } from "./scope";

const NOW = new Date(2026, 9, 24, 15, 30).getTime();
const AT = new Date(2026, 9, 22, 10).getTime();
const page = (id: string, name: string, lines: PageEntry["lines"]): PageEntry => ({
  id,
  kind: "person",
  name,
  ring: 2,
  lines,
  links: [],
  at: NOW,
  second: "",
  preview: "x",
});

describe("a fact on two pages", () => {
  const shared = { id: "shared", text: "Tomas is vegetarian", at: AT };
  const ines = page("ines", "Ines", [shared]);
  const tomas = page("tomas", "Tomas", [shared]);
  // the fact is filed on Ines first; Tomas holds it too
  const fact: TabFact = { key: "shared", lineId: "shared", text: shared.text, at: AT, sensitive: false, page: ines, state: "kept" } as TabFact;
  const index = buildIndex([fact], [page("you", "You", []), ines, tomas], NOW);
  const week = periodAt("week", AT, NOW);

  it("is a fact of both pages, and both are new, in the tab as in the growth screen and the births", () => {
    const scope = scopeOf(index, week.start, week.end);
    const stats = statsOf(index, week);
    expect(scope.fresh.map((t) => t.page.name).sort()).toEqual(["Ines", "Tomas"]);
    expect(scope.fresh.map((t) => t.page.name)).toEqual(stats.fresh.map((t) => t.page.name));
    expect(index.births.filter((born) => born >= week.start && born < week.end)).toHaveLength(2);
  });
});
