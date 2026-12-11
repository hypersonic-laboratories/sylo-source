// What the tab's front says first: the counts, the recent days of growth, the page worth opening today, the newest facts and page changes.
import { describe, expect, it } from "vitest";

import { DAY, startOfDay } from "../../things/time";

import type { NotedLine } from "../noted/source";
import { NO_PARTS, type PageEntry, type PageLine } from "../pages/source";
import {
  BARS_PHONE,
  BARS_WIDE,
  barDays,
  barHeights,
  countsWords,
  DAYS_HELD,
  digestOf,
  type FrontFact,
  factFace,
  factPress,
  factsOfNotes,
  factsOfPages,
  growthWords,
  isEmpty,
  learned,
  newView,
} from "./new-view";

// a Thursday noon, so "days ago" never crosses a day boundary in any time zone the tests run in
const NOW = new Date(2026, 9, 15, 12).getTime();

function line(id: string, ago: number, extra: Partial<PageLine> = {}): PageLine {
  return { id, text: `Fact ${id}`, at: NOW - ago * DAY, ...extra };
}

function page(id: string, lines: PageLine[], extra: Partial<PageEntry> = {}): PageEntry {
  return {
    id,
    kind: "person",
    name: id.toUpperCase(),
    ring: 2,
    lines,
    links: [],
    at: lines.length ? Math.max(...lines.map((l) => l.at)) : 0,
    second: `${lines.length} facts`,
    preview: lines[0]?.text ?? "",
    ...extra,
  };
}

const YOU_PAGE = page("you", [line("y1", 1)], { name: "You", preview: "Fact y1" });

describe("Featured counts a fact by the day it was said", () => {
  it("a history kept today whose facts were said long ago does not make its page 'grown this week'", () => {
    const old = page("old", [line("o1", 0), line("o2", 0)]);
    const fresh = page("fresh", [line("f1", 2)]);
    const facts = factsOfPages([old, fresh], NO_PARTS).map((fact) => (fact.page?.id === "old" ? { ...fact, said: "2023-03-05" } : fact));
    // kept today but said in 2023: not this week's. Over two visits Featured turns through both pages; only the one said two days ago grew
    const grew = new Map(
      [0, 1].map((visit) => [
        newView([YOU_PAGE, old, fresh], facts, NOW, visit).featured?.page.id,
        newView([YOU_PAGE, old, fresh], facts, NOW, visit).featured?.grew,
      ]),
    );
    expect(Object.fromEntries(grew)).toEqual({ old: 0, fresh: 1 });
  });
});

describe("the digest of what is held", () => {
  it("counts facts once and every page, yours too, as the Pages tab lists them", () => {
    const ana = page("ana", [line("a1", 1), line("a2", 3)]);
    const view = newView([YOU_PAGE, ana], factsOfPages([YOU_PAGE, ana], NO_PARTS), NOW);
    expect(view.facts).toBe(3);
    expect(view.pages).toBe(2);
    expect(view.others).toBe(1);
    expect(countsWords(view, undefined)).toBe("3\u00A0facts · 2\u00A0pages");
    expect(countsWords(view, 6)).toBe("3\u00A0facts · 2\u00A0pages · 6\u00A0sources");
    // yours is a page like any other; none of a kind is not said
    const alone = newView([YOU_PAGE], factsOfPages([YOU_PAGE], NO_PARTS), NOW);
    expect(countsWords(alone, 0)).toBe("1\u00A0fact · 1\u00A0page");
    expect(isEmpty(alone)).toBe(false);
    expect(isEmpty(newView([YOU_PAGE], [], NOW))).toBe(true);
  });

  it("buckets facts into calendar days, the last being today, so every recent day has a bar of its own", () => {
    // one a day for the last five days, two on the sixth, and one older than the days held
    const p = page("ana", [line("a", 0), line("b", 1), line("c", 2), line("d", 3), line("e", 4), line("f", 5), line("g", 5.1), line("h", DAYS_HELD + 3)]);
    const view = newView([p], factsOfPages([p], NO_PARTS), NOW);
    expect(view.days).toHaveLength(DAYS_HELD);
    expect(view.days.slice(-7)).toEqual([0, 2, 1, 1, 1, 1, 1]);
    // a fact older than the days held counts in the total and in no bar
    expect(view.days.reduce((sum, count) => sum + count, 0)).toBe(7);
    expect(view.facts).toBe(8);
    // this week is the last seven days, as it was when the bars were weeks
    expect(view.thisWeek).toBe(7);
    expect(growthWords(view)).toBe("+7 this week");
  });

  it("puts a fact at the day it falls in on the clock, not by hours: yesterday evening is yesterday even a few hours ago", () => {
    const evening = new Date(2026, 9, 14, 22).getTime();
    const early = new Date(2026, 9, 15, 0, 5).getTime();
    const p = page("ana", [
      { id: "a", text: "Fact a", at: evening },
      { id: "b", text: "Fact b", at: early },
    ]);
    const view = newView([p], factsOfPages([p], NO_PARTS), NOW);
    expect(view.days.slice(-2)).toEqual([1, 1]);
  });

  it("draws the last few days the screen has room for: two weeks on a phone, a month on a wide window", () => {
    const view = newView([], [], NOW);
    expect(barDays(view, BARS_PHONE)).toHaveLength(14);
    expect(barDays(view, BARS_WIDE)).toHaveLength(30);
    expect(barDays(view, 99)).toHaveLength(DAYS_HELD);
  });

  it("counts a fact stamped a little after the screen's clock in this week: one your Sylo just wrote, read with a minute-old now", () => {
    // the screen's now moves once a minute and the edge stamps a fact with its own clock, so a fact written during a turn is ahead of it
    const p = page("ana", [line("a", 0), line("b", -30_000 / DAY)]);
    const view = newView([p], factsOfPages([p], NO_PARTS), NOW);
    expect(view.thisWeek).toBe(2);
    expect(view.days.reduce((sum, count) => sum + count, 0)).toBe(2);
    expect(growthWords(view)).toBe("+2 this week");
  });

  it("says plainly when nothing came this week", () => {
    const p = page("ana", [line("a", 20)]);
    expect(growthWords(newView([p], factsOfPages([p], NO_PARTS), NOW))).toBe("Nothing new this week");
  });

  it("lists the newest facts first and the newest page changes first", () => {
    const old = page("old", [line("o", 40)]);
    const fresh = page("fresh", [line("f1", 1), line("f2", 2)]);
    const mid = page("mid", [line("m1", 20), line("m2", 3)]);
    const view = newView([YOU_PAGE, old, fresh, mid], factsOfPages([YOU_PAGE, old, fresh, mid], NO_PARTS), NOW);
    expect(view.recent.map((fact) => fact.lineId).slice(0, 4)).toEqual(["y1", "f1", "f2", "m2"]);
    expect(view.changes.map((change) => change.page.id)).toEqual(["fresh", "mid", "old"]);
    expect(view.changes.map((change) => change.words)).toEqual(["New", "1\u00A0new fact", "Updated"]);
  });

  it("features a page that grew this week, a different one on another day, never yours and never one of sensitive facts only", () => {
    const quiet = page("quiet", [line("q", 30)]);
    const sensitive = page("hush", [line("h1", 1, { sensitive: true }), line("h2", 1, { sensitive: true })], { preview: "Sensitive facts" });
    const a = page("a", [line("a1", 1), line("a2", 2)]);
    const b = page("b", [line("b1", 2)]);
    const all = [YOU_PAGE, quiet, sensitive, a, b];
    const has = { ...NO_PARTS, sensitive: true };
    const facts = factsOfPages(all, has);
    const today = newView(all, facts, NOW).featured;
    const tomorrow = newView(all, facts, NOW + DAY).featured;
    // the pages that grew come first, then the quiet one: Featured turns through them, so a week with little new still changes
    expect(newView(all, facts, NOW, 0).featured?.page.id).toBe(["a", "b", "quiet"][Math.floor(startOfDay(NOW) / DAY) % 3]);
    expect(["a", "b", "quiet"]).toContain(today?.page.id);
    expect(["a", "b", "quiet"]).toContain(tomorrow?.page.id);
    expect(today?.page.id).not.toBe(tomorrow?.page.id);
    for (let day = 0; day < 6; day++) expect(["you", "hush"]).not.toContain(newView(all, facts, NOW + day * DAY).featured?.page.id);
  });

  it("features another page on the next visit, turning through them all before it comes back", () => {
    const pagesIn = [page("a", [line("a1", 1), line("a2", 2)]), page("b", [line("b1", 2)]), page("c", [line("c1", 3)]), page("old", [line("o1", 40)])];
    const all = [YOU_PAGE, ...pagesIn];
    const facts = factsOfPages(all, NO_PARTS);
    const seen = [0, 1, 2, 3].map((visit) => newView(all, facts, NOW, visit).featured?.page.id);
    expect(new Set(seen).size).toBe(4);
    // the same visit is the same page, so drawing the tab again within it never moves the card
    expect(newView(all, facts, NOW, 7).featured?.page.id).toBe(newView(all, facts, NOW, 7).featured?.page.id);
    // and a pool of one has nothing to turn to
    const only = [YOU_PAGE, page("solo", [line("s1", 1)])];
    expect([0, 1, 2].map((visit) => newView(only, factsOfPages(only, NO_PARTS), NOW, visit).featured?.page.id)).toEqual(["solo", "solo", "solo"]);
  });

  it("never features a reference article, which every new account has: the pick is a page of the person's own life", () => {
    const pod = page("pod", [line("p1", 0), line("p2", 0), line("p3", 0)], { name: "Pod", kind: "concept" });
    const sylo = page("sylo", [line("s1", 0)], { name: "Sylo", kind: "concept" });
    const mine = page("porto", [line("m1", 1)], { name: "Porto", kind: "place" });
    for (const withMine of [
      [YOU_PAGE, pod, sylo],
      [YOU_PAGE, pod, sylo, mine],
    ]) {
      for (let day = 0; day < 6; day++) {
        const featured = newView(withMine, factsOfPages(withMine, NO_PARTS), NOW + day * DAY).featured;
        expect(featured?.page.id).not.toBe("pod");
        expect(featured?.page.id).not.toBe("sylo");
      }
    }
    expect(newView([YOU_PAGE, pod, sylo], factsOfPages([YOU_PAGE, pod, sylo], NO_PARTS), NOW).featured).toBeUndefined();
    expect(newView([YOU_PAGE, pod, mine], factsOfPages([YOU_PAGE, pod, mine], NO_PARTS), NOW).featured?.page.id).toBe("porto");
  });

  it("features nothing when no page has a fact to show", () => {
    expect(newView([YOU_PAGE], factsOfPages([YOU_PAGE], NO_PARTS), NOW).featured).toBeUndefined();
  });

  it("is empty with no fact and no page beside yours", () => {
    expect(isEmpty(newView([page("you", [])], [], NOW))).toBe(true);
    expect(isEmpty(newView([YOU_PAGE], factsOfPages([YOU_PAGE], NO_PARTS), NOW))).toBe(false);
  });

  it("scales the bars to the busiest day and leaves a quiet one low", () => {
    expect(barHeights([0, 1, 4])).toEqual([0, 0.5, 1]);
    // a day a fifth the size of the busiest one still reads, at under half its height
    expect(barHeights([4, 20])[0]).toBeGreaterThan(0.4);
    expect(barHeights([0, 0])).toEqual([0, 0]);
  });
});

describe("the facts from the list of notes", () => {
  const note = (id: string, ago: number, extra: Partial<NotedLine> = {}): NotedLine => ({ id, text: `Note ${id}`, at: NOW - ago * DAY, by: "sylo", ...extra });

  it("keeps sensitivity and where a note was learned, which the pages drawn over it do not carry, and leaves faded notes out", () => {
    const ana = page("ana", [line("n1", 1), line("n2", 2), line("n3", 3)]);
    const facts = factsOfNotes(
      [
        note("n1", 1, { sources: [{ source: "src-1" }] }),
        note("n2", 2, { sensitive: true }),
        note("n3", 3, { faded: true }),
        note("n4", 4, { from: "chatgpt" }),
      ],
      [ana],
    );
    expect(facts.map((fact) => fact.key)).toEqual(["n1", "n2", "n4"]);
    expect(facts[0]).toMatchObject({ sourceId: "src-1", page: ana });
    expect(facts[1]?.sensitive).toBe(true);
    expect(facts[2]).toMatchObject({ from: "chatgpt" });
    expect(facts[2]?.page).toBeUndefined();
  });

  it("carries the day a fact was said, whoever kept it, so its row can tell it; nothing where no day is known", () => {
    const [said, mine, none] = factsOfNotes(
      [note("n1", 1, { by: "import", day: "2024-03-04" }), note("n2", 1, { by: "you", day: "2024-03-04" }), note("n3", 1)],
      [],
    );
    expect(said?.said).toBe("2024-03-04");
    expect(mine?.said).toBe("2024-03-04");
    expect(none?.said).toBeUndefined();
  });

  it("places a fact by the day it was said: a history brought in today is not today's growth, nor this week's (G3)", () => {
    const kept = NOW - 60_000;
    const lines = [note("t1", 0, { at: kept }), note("old", 0, { at: kept, by: "import", day: "2024-07-14" }), note("t2", 0, { at: kept - 1000 })];
    const view = newView([], factsOfNotes(lines, []), NOW);
    // counted among all the facts, in no bar of the recent days, and not in this week
    expect(view.facts).toBe(3);
    expect(view.days.reduce((sum, count) => sum + count, 0)).toBe(2);
    expect(view.thisWeek).toBe(2);
    // listed after the facts of today, though it was kept after one of them
    expect(view.recent.map((fact) => fact.lineId)).toEqual(["t1", "t2", "old"]);
  });

  it("never lists a sensitive fact by its words in the featured page", () => {
    const hush = page("hush", [line("n1", 1)], { preview: "Fact n1" });
    const facts: FrontFact[] = factsOfNotes([note("n1", 1, { sensitive: true })], [hush]);
    expect(newView([hush], facts, NOW).featured).toBeUndefined();
  });

  it("draws a sensitive fact in Just learned with neither its words nor whose it is: no page's name, no disc, as the list hides its subjects", () => {
    const lee = page("lee", [line("n1", 1), line("n2", 2)], { name: "Dr. Lee" });
    const [hidden, plain] = factsOfNotes([note("n1", 1, { sensitive: true }), note("n2", 2)], [lee]);
    expect(hidden && factFace(hidden, NOW)).toEqual({ words: "A sensitive fact", who: undefined, page: undefined });
    expect(plain && factFace(plain, NOW)).toEqual({ words: "Note n2", who: "Dr. Lee", page: lee });
    const [mine, nowhere] = factsOfNotes([note("y1", 1), note("x1", 1)], [YOU_PAGE]);
    expect(mine && factFace(mine, NOW)).toMatchObject({ who: "You" });
    expect(nowhere && factFace(nowhere, NOW)).toEqual({ words: "Note x1", who: "You", page: undefined });
  });

  it("draws, once the person shows it, its words, whose it is and its page, in the Just learned list and the graph's card", () => {
    const lee = page("lee", [line("n1", 1)], { name: "Dr. Lee" });
    const [hidden] = factsOfNotes([note("n1", 1, { sensitive: true })], [lee]);
    expect(hidden && factFace(hidden, NOW, true)).toEqual({ words: "Note n1", who: "Dr. Lee", page: lee });
    expect(hidden && factFace(hidden, NOW, false)).toEqual({ words: "A sensitive fact", who: undefined, page: undefined });
  });
});

describe("held across visits", () => {
  it("hands back the same digest until the pages, the notes or the day change", () => {
    const p = [YOU_PAGE, page("ana", [line("a1", 1)])];
    const first = digestOf({ pages: p, has: NO_PARTS, lines: undefined, now: NOW });
    expect(digestOf({ pages: p, has: NO_PARTS, lines: undefined, now: NOW + 60_000 })).toBe(first);
    expect(digestOf({ pages: [...p], has: NO_PARTS, lines: undefined, now: NOW })).not.toBe(first);
    expect(digestOf({ pages: p, has: NO_PARTS, lines: undefined, now: NOW + DAY })).not.toBe(first);
  });
});

describe("Featured within one visit", () => {
  // a visit number no other test uses, with the parity that would send a re-ranked pool of two to its first page
  const dayNumber = Math.floor(startOfDay(NOW) / DAY);
  const visit = 5001 + ((dayNumber + 5001) % 2);

  it("keeps the page it first showed when pages arrive late and re-rank the pool, until the next visit", () => {
    const early = page("ana", [line("a1", 30)]);
    const late = page("bob", [line("b1", 1), line("b2", 2), line("b3", 3)]);
    const arrived = [YOU_PAGE, early, late];
    // without the pin, the pool of two (bob grew most, then ana) would turn to bob on this visit: the test can come out different
    expect(newView(arrived, factsOfPages(arrived, NO_PARTS), NOW, visit).featured?.page.id).toBe("bob");

    const first = digestOf({ pages: [YOU_PAGE, early], has: NO_PARTS, lines: undefined, now: NOW, visit });
    expect(first.featured?.page.id).toBe("ana");
    const later = digestOf({ pages: arrived, has: NO_PARTS, lines: undefined, now: NOW + 20_000, visit });
    expect(later.featured?.page.id).toBe("ana");
    // a day that turns inside the visit moves nothing either
    expect(digestOf({ pages: [...arrived], has: NO_PARTS, lines: undefined, now: NOW + DAY, visit }).featured?.page.id).toBe("ana");
    // the next visit picks afresh, as it would have with no pin
    const fresh = newView(arrived, factsOfPages(arrived, NO_PARTS), NOW, visit + 1).featured?.page.id;
    expect(digestOf({ pages: [...arrived], has: NO_PARTS, lines: undefined, now: NOW, visit: visit + 1 }).featured?.page.id).toBe(fresh);
  });

  it("turns to another page only when the one it showed can no longer be featured", () => {
    const ana = page("ana", [line("a1", 3)]);
    const bob = page("bob", [line("b1", 2)]);
    const v = visit + 10;
    expect(digestOf({ pages: [YOU_PAGE, ana, bob], has: NO_PARTS, lines: undefined, now: NOW, visit: v }).featured).toBeDefined();
    const shown = digestOf({ pages: [YOU_PAGE, ana, bob], has: NO_PARTS, lines: undefined, now: NOW + 1, visit: v }).featured?.page.id;
    const left = shown === "ana" ? bob : ana;
    expect(digestOf({ pages: [YOU_PAGE, left], has: NO_PARTS, lines: undefined, now: NOW, visit: v }).featured?.page.id).toBe(left.id);
  });
});

describe("what a press on a fact in Just learned does", () => {
  const ana = page("ana", [line("a1", 1)]);
  const [fact] = factsOfPages([ana], NO_PARTS);

  it("opens the fact's sheet, and goes to no page, where the list of notes holds it", () => {
    expect(factPress(fact, new Set(["a1"]))).toEqual({ kind: "sheet", ids: ["a1"] });
  });

  it("opens a sheet even for a fact on no page", () => {
    const { page: _page, ...loose } = fact;
    expect(factPress(loose, new Set(["a1"]))).toEqual({ kind: "sheet", ids: ["a1"] });
  });

  it("does nothing for a fact the list no longer holds", () => {
    expect(factPress(fact, new Set(["other"]))).toBeUndefined();
  });

  it("falls back to the page at the line only where there is no list of notes", () => {
    expect(factPress(fact, undefined)).toEqual({ kind: "page", href: "/mepedia/ana?open=a1" });
  });
});

describe("what was learned", () => {
  // the reference article every account starts with is about Sylo, not the person: a new account is never told it learned its sentences
  const guide = page("sylo", [line("g1", 0), line("g2", 0), line("g3", 0)], { kind: "concept", name: "Sylo" });

  it("leaves out the built-in guide's facts, and keeps the person's own", () => {
    const facts = factsOfPages([YOU_PAGE, guide], NO_PARTS);
    expect(learned(facts).map((fact) => fact.key)).toEqual(["you/y1"]);
    expect(newView([YOU_PAGE, guide], facts, NOW).thisWeek).toBe(1);
  });

  it("keeps a fact that sits on no page", () => {
    const loose: { key: string; page?: PageEntry } = { key: "loose" };
    expect(learned([loose])).toHaveLength(1);
  });
});
