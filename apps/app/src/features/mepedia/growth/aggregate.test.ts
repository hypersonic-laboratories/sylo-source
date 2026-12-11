// What the growth screen counts: the index over facts and pages, each period's numbers, the pages as they stood, the timeline's bars.
import { describe, expect, it } from "vitest";

import { DAY } from "../../things/time";
import type { FrontFact } from "../front/new-view";
import { GUIDE_SUBJECTS } from "../guides";
import type { PageEntry, PageLine } from "../pages/source";
import { barHeights, barsOf, buildIndex, changeWords, countUpTo, fractionOf, lowerBound, marksOf, momentAt, pagesAsOf, statsOf } from "./aggregate";
import { periodAt } from "./periods";

// a Saturday afternoon: this week began Monday the 19th
const NOW = new Date(2026, 9, 24, 15, 30).getTime();
const day = (n: number, hour = 10) => new Date(2026, 9, 24 - n, hour).getTime();

function page(id: string, extra: Partial<PageEntry> = {}): PageEntry {
  return { id, kind: "person", name: id.toUpperCase(), ring: 2, lines: [] as PageLine[], links: [], at: NOW, second: "", preview: "x", ...extra };
}
const YOU = page("you", { name: "You" });
const ANA = page("ana");
const LISBON = page("lisbon", { kind: "place" });
const CAR = page("car", { kind: "project", name: "Car search" });
const ROAD = page("road", { kind: "place", name: "Mill Road" });
const PAGES = [YOU, ANA, LISBON, CAR, ROAD];

let n = 0;
function fact(at: number, on?: PageEntry, extra: Partial<FrontFact> = {}): FrontFact {
  const key = `f${n++}`;
  return { key, lineId: key, text: `Fact ${key}`, at, sensitive: false, ...(on === undefined ? {} : { page: on }), ...extra };
}

/** Ana from three weeks ago, Lisbon from ten days ago, Car search and Mill Road this week. */
function world(): FrontFact[] {
  return [
    fact(day(22), ANA),
    fact(day(21), ANA),
    fact(day(15), LISBON),
    fact(day(8), LISBON),
    fact(day(10), ANA),
    fact(day(4), CAR),
    fact(day(3), CAR),
    fact(day(3, 14), CAR),
    fact(day(2), ROAD),
    fact(day(1), CAR),
    fact(day(0, 9), ANA),
  ];
}

describe("the index", () => {
  it("sorts the facts, reaches back to the first one and never past now", () => {
    const facts = world();
    const index = buildIndex([...facts].reverse(), PAGES, NOW);
    expect(index.facts.map((f) => f.at)).toEqual([...facts].map((f) => f.at).sort((a, b) => a - b));
    expect(index.begin).toBe(new Date(2026, 9, 2).getTime());
    expect(index.now).toBe(NOW);
  });

  it("keeps a fortnight of timeline for a first day", () => {
    const index = buildIndex([fact(day(0, 9), ANA)], PAGES, NOW);
    expect(Math.round((NOW - index.begin) / DAY)).toBeGreaterThanOrEqual(13);
  });

  it("takes a fact a little ahead of the clock as the end of the timeline", () => {
    const ahead = NOW + 60_000;
    expect(buildIndex([fact(ahead, ANA)], PAGES, NOW).now).toBe(ahead);
  });

  it("is empty and still sound with no facts", () => {
    const index = buildIndex([], [YOU], NOW);
    expect(index.facts).toEqual([]);
    expect(statsOf(index, periodAt("week", NOW, NOW)).facts).toEqual([]);
    expect(barsOf(index, 60).every((count) => count === 0)).toBe(true);
  });
});

describe("a period's numbers", () => {
  const index = buildIndex(world(), PAGES, NOW);
  const week = periodAt("week", NOW, NOW);

  it("counts the period's facts, newest first, and the period before's", () => {
    const stats = statsOf(index, week);
    expect(stats.facts).toHaveLength(6);
    expect(stats.facts.map((f) => f.at)).toEqual([...stats.facts.map((f) => f.at)].sort((a, b) => b - a));
    expect(stats.before).toBe(2);
  });

  it("holds each period's numbers: the same object back for the same period", () => {
    expect(statsOf(index, week)).toBe(statsOf(index, periodAt("week", day(0), NOW)));
    expect(statsOf(index, week)).not.toBe(statsOf(index, periodAt("day", NOW, NOW)));
  });

  it("splits the facts by the kind of page they sit on", () => {
    expect(statsOf(index, week).kinds).toEqual([
      { kind: "project", n: 4 },
      { kind: "person", n: 1 },
      { kind: "place", n: 1 },
    ]);
  });

  it("names what the period was mostly about, the most first", () => {
    expect(statsOf(index, week).top.map((t) => [t.page.name, t.n])).toEqual([
      ["Car search", 4],
      ["ANA", 1],
      ["Mill Road", 1],
    ]);
  });

  it("finds the pages born in the period, and puts them first among the pages it touched", () => {
    const stats = statsOf(index, week);
    expect(stats.fresh.map((t) => t.page.name)).toEqual(["Car search", "Mill Road"]);
    expect(stats.touched.map((t) => [t.page.name, t.fresh])).toEqual([
      ["Car search", true],
      ["Mill Road", true],
      ["ANA", false],
    ]);
  });

  it("counts a page a fact sits on beside another as touched and new, as the import's own record counts it (the year said 5 new pages and left out two)", () => {
    const tomas = page("tomas", { name: "Tomas", lines: [{ id: "shared", text: "Tomas is vegetarian", at: day(2) }] });
    const car = page("car", { kind: "project", name: "Car search", lines: [{ id: "shared", text: "Tomas is vegetarian", at: day(2) }] });
    // the fact's first page is Car search; Tomas holds it too
    const shared: FrontFact = { key: "shared", lineId: "shared", text: "Tomas is vegetarian", at: day(2), sensitive: false, page: car };
    const stats = statsOf(buildIndex([shared], [YOU, car, tomas], NOW), periodAt("week", day(2), NOW));
    expect(stats.fresh.map((t) => t.page.name).sort()).toEqual(["Car search", "Tomas"]);
    expect(stats.touched.map((t) => t.n)).toEqual([1, 1]);
  });

  it("reads a day as a period of its own", () => {
    const first = statsOf(index, periodAt("day", day(4), NOW));
    expect(first.facts).toHaveLength(1);
    expect(first.fresh.map((t) => t.page.name)).toEqual(["Car search"]);
    const next = statsOf(index, periodAt("day", day(3), NOW));
    expect(next.facts).toHaveLength(2);
    expect(next.fresh).toEqual([]);
    expect(next.touched.map((t) => t.fresh)).toEqual([false]);
  });

  it("reads a month and a year over the whole history", () => {
    expect(statsOf(index, periodAt("month", NOW, NOW)).facts).toHaveLength(11);
    expect(statsOf(index, periodAt("year", NOW, NOW)).facts).toHaveLength(11);
    expect(statsOf(index, periodAt("month", new Date(2026, 8, 20).getTime(), NOW)).facts).toHaveLength(0);
  });

  it("says what Mepedia held at the period's end: the facts and the pages by then", () => {
    const early = statsOf(index, periodAt("week", day(15), NOW));
    expect(early.factsThen).toBe(3);
    expect(early.pagesThen).toBe(3);
    expect(statsOf(index, week).factsThen).toBe(11);
    expect(statsOf(index, week).pagesThen).toBe(5);
  });

  it("counts a sensitive fact as a private fact, and names no page and no topic for it", () => {
    const secret = fact(day(0, 8), ANA, { sensitive: true });
    const withSecret = buildIndex([...world(), secret], PAGES, NOW);
    const stats = statsOf(withSecret, week);
    expect(stats.facts).toHaveLength(7);
    expect(stats.kinds.find((k) => k.kind === "private")).toEqual({ kind: "private", n: 1 });
    expect(stats.top.find((t) => t.page.id === "ana")?.n).toBe(1);
  });

  // Mark sensitive on the only fact of a page: the Pages tab, the headline's new pages, the graph's caption and its nodes all drop it together
  // (import-7 owner-proxy: the tab said 8 pages while the graph kept saying 10 and drew the page's name).
  describe("a fact marked sensitive that was its page's only one", () => {
    // a live source's pages carry no sensitive mark on their lines: the facts do, and the index reads them
    const line = (id: string): PageLine => ({ id, text: id, at: day(1) });
    const asPage = (id: string, lines: PageLine[]) => page(id, { lines });
    const pepper = asPage("pepper", [line("p1")]);
    const facts = (sensitive: boolean) => [fact(day(2), ANA), fact(day(1), pepper, { lineId: "p1", sensitive })];
    const seen = (sensitive: boolean) => {
      const pages = [YOU, ANA, pepper];
      const index = buildIndex(facts(sensitive), pages, NOW);
      const stats = statsOf(index, periodAt("week", NOW, NOW));
      return {
        caption: pagesAsOf(index, NOW).length,
        pagesThen: stats.pagesThen,
        tab: stats.touched.length,
        fresh: stats.fresh.length,
      };
    };
    it("is counted while it shows, by the tab and the graph alike", () => {
      expect(seen(false)).toEqual({ caption: 3, pagesThen: 3, tab: 2, fresh: 2 });
    });
    it("leaves the caption, the graph and the lists at once", () => {
      // you + ana: the lists hold one page, the graph holds you and it; Pepper is nowhere, and its page lines say nothing of the mark
      const after = seen(true);
      expect(after).toEqual({ caption: 2, pagesThen: 2, tab: 1, fresh: 1 });
      expect(after.caption - 1).toBe(after.tab);
      expect(pepper.lines.some((each) => each.sensitive !== undefined)).toBe(false);
      expect(pagesAsOf(buildIndex(facts(true), [YOU, ANA, pepper], NOW), NOW).map((p) => p.id)).toEqual(["you", "ana"]);
    });
    it("is not the birth of a page that has a visible fact too", () => {
      const both = asPage("pepper", [line("p1"), line("p2")]);
      const index = buildIndex([fact(day(20), both, { lineId: "p1", sensitive: true }), fact(day(1), both, { lineId: "p2" })], [YOU, both], NOW);
      expect(index.bornOf.get("pepper")).toBe(day(1));
      expect(pagesAsOf(index, NOW).map((p) => p.id)).toEqual(["you", "pepper"]);
    });
  });

  it("never names your own page, your Sylo's or a reference article, and never counts them as new", () => {
    const guide = page("g", { kind: "concept", name: [...GUIDE_SUBJECTS][0] });
    const sylo = page("s", { own: "sylo", kind: "work", name: "Sylo" });
    const mine = buildIndex([fact(day(0, 8), YOU), fact(day(0, 9), guide), fact(day(0, 10), sylo)], [YOU, guide, sylo], NOW);
    const stats = statsOf(mine, week);
    expect(stats.facts).toHaveLength(3);
    expect(stats.top).toEqual([]);
    expect(stats.fresh).toEqual([]);
  });

  it("has a first period that nothing came before", () => {
    expect(statsOf(index, periodAt("week", day(22), NOW)).before).toBe(0);
    expect(changeWords(4, 0)).toBe("New");
    expect(changeWords(0, 0)).toBeUndefined();
    expect(changeWords(11, 10)).toBe("+10%");
    expect(changeWords(3, 4)).toBe("−25%");
    expect(changeWords(4, 4)).toBe("Same as before");
  });
});

describe("the pages as they stood", () => {
  const index = buildIndex(world(), PAGES, NOW);

  it("lists yours first, then each page from the moment of its first fact", () => {
    expect(pagesAsOf(index, index.begin).map((p) => p.id)).toEqual(["you"]);
    expect(pagesAsOf(index, day(22)).map((p) => p.id)).toEqual(["you", "ana"]);
    expect(pagesAsOf(index, day(14)).map((p) => p.id)).toEqual(["you", "ana", "lisbon"]);
    expect(pagesAsOf(index, NOW).map((p) => p.id)).toEqual(["you", "ana", "lisbon", "car", "road"]);
  });

  it("hands back the same list for the same set of pages, so a graph is told nothing new", () => {
    expect(pagesAsOf(index, day(14, 12))).toBe(pagesAsOf(index, day(14, 20)));
    expect(pagesAsOf(index, day(14))).not.toBe(pagesAsOf(index, NOW));
  });

  it("is born at the page's own date when that is sooner than its first fact", () => {
    const old = page("old", { createdAt: day(30) });
    const early = buildIndex([...world(), fact(day(0, 8), old)], [...PAGES, old], NOW);
    expect(early.bornOf.get("old")).toBe(day(30));
  });

  it("keeps few lists, however far the timeline is dragged", () => {
    for (let d = 0; d < 22; d++) pagesAsOf(index, day(d, d));
    expect(index.slices.size).toBeLessThanOrEqual(8);
  });
});

describe("the timeline", () => {
  const index = buildIndex(world(), PAGES, NOW);

  it("draws a bar a day, up to the most it is given, every fact in one", () => {
    const bars = barsOf(index, 100);
    expect(bars).toHaveLength(23);
    expect(bars.reduce((a, b) => a + b, 0)).toBe(11);
    expect(barsOf(index, 6)).toHaveLength(6);
    expect(barsOf(index, 6).reduce((a, b) => a + b, 0)).toBe(11);
  });

  it("maps a moment to a place and back", () => {
    expect(fractionOf(index, index.begin)).toBe(0);
    expect(fractionOf(index, NOW)).toBe(1);
    expect(fractionOf(index, NOW + DAY)).toBe(1);
    expect(momentAt(index, 0)).toBe(index.begin);
    expect(momentAt(index, 1)).toBe(index.now);
    expect(fractionOf(index, momentAt(index, 0.37))).toBeCloseTo(0.37, 6);
  });

  it("marks it with evenly spaced dates, ending on Now", () => {
    expect(marksOf(index.begin, index.now)).toEqual(["Oct 2", "Oct 7", "Oct 13", "Oct 18", "Now"]);
    expect(marksOf(NOW - 200 * DAY, NOW)).toHaveLength(5);
    expect(marksOf(NOW - 200 * DAY, NOW)[0]).toBe("Apr");
    expect(marksOf(NOW - 500 * DAY, NOW)[0]).toBe("Jun ’25");
  });
});

describe("the sorted lookups", () => {
  it("find the first at or after, and count those at or before", () => {
    const list = [1, 3, 3, 5, 9];
    expect(lowerBound(list, 3)).toBe(1);
    expect(lowerBound(list, 4)).toBe(3);
    expect(lowerBound(list, 100)).toBe(5);
    expect(countUpTo(list, 3)).toBe(3);
    expect(countUpTo(list, 0)).toBe(0);
  });
});

describe("the timeline's bars", () => {
  it("draws a first fact as a small mark, not a wall", () => {
    const [one] = barHeights([1, 0, 0, 0]);
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThan(0.4);
  });
  it("never lets a bar fill the track, and leaves a quiet day empty", () => {
    const heights = barHeights([0, 3, 40, 400]);
    expect(heights[0]).toBe(0);
    expect(Math.max(...heights)).toBeLessThanOrEqual(0.8);
    expect(heights[1]).toBeLessThan(heights[2]);
  });
  it("lets one huge day leave the others readable", () => {
    const heights = barHeights([...new Array(60).fill(4), 5000]);
    expect(heights[0]).toBeGreaterThan(0.3);
  });
});

describe("a fact said long ago belongs to the day it was said (G3)", () => {
  // a history imported today: kept on the 24th of this year, said on Jul 14, 2024
  const said = new Date(2024, 6, 14).getTime();
  const old = () => fact(day(0, 9), ANA, { said: "2024-07-14" });
  const index = () => buildIndex([old(), fact(day(3), CAR), fact(day(2), CAR)], PAGES, NOW);

  it("is in July 2024's period and not in this year's", () => {
    const i = index();
    const july = statsOf(i, periodAt("month", said, NOW));
    expect(july.facts).toHaveLength(1);
    expect(july.facts[0]?.said).toBe("2024-07-14");
    const year = statsOf(i, periodAt("year", NOW, NOW));
    expect(year.facts.map((f) => f.said)).toEqual([undefined, undefined]);
    expect(year.facts).toHaveLength(2);
    expect(statsOf(i, periodAt("year", said, NOW)).facts).toHaveLength(1);
  });

  it("is not this week's, and is not counted in the timeline's last bar", () => {
    const i = index();
    expect(statsOf(i, periodAt("week", NOW, NOW)).facts).toHaveLength(2);
    expect(i.times[0]).toBe(said);
    expect(i.times).toEqual([...i.times].sort((a, b) => a - b));
    expect(i.begin).toBe(new Date(2024, 6, 14).getTime());
  });

  it("is born, with its page, on the day it was said", () => {
    const i = buildIndex([old()], PAGES, NOW);
    expect(i.bornOf.get("ana")).toBe(said);
  });

  it("keeps a fact said the day it was kept where it was kept", () => {
    const i = buildIndex([fact(day(0, 9), ANA, { said: "2026-10-24" })], PAGES, NOW);
    expect(i.times[0]).toBe(day(0, 9));
  });
});
