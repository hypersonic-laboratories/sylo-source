import { describe, expect, it } from "vitest";

import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import { YOU } from "../types";

import { bornOf, eased, growthOf, LEAD, MAX_NODES, replayTimes, TAIL, weightOf } from "./growth";
import { syntheticPages } from "./synthetic";

const DAY = 86_400_000;

function page(id: string, ats: number[], to: string[] = [], extra: Partial<PageEntry> = {}, kind: Kind = "person"): PageEntry {
  return {
    id,
    kind,
    name: id.toUpperCase(),
    ring: 2,
    lines: ats.map((at, i) => ({ id: `${id}${i}`, text: "never shown", at })),
    links: to.map((t) => ({ to: t })),
    at: Math.max(0, ...ats),
    second: "",
    preview: "",
    ...extra,
  };
}

describe("growthOf: the cap and the pages kept past it", () => {
  // a big Mepedia of heavy pages, and light ones an import made: the cap would drop exactly those
  const heavy = Array.from({ length: 12 }, (_, i) => page(`h${i}`, [1, 2, 3, 4, 5, 6, 7, 8]));
  const light = [page("n1", [9]), page("n2", [9])];
  it("drops the lightest when it must", () => {
    const g = growthOf([page(YOU, [1]), ...heavy, ...light], undefined, 10);
    expect(g.nodes.map((n) => n.id)).not.toContain("n1");
    expect(g.hidden).toBe(5);
  });
  it("keeps the pages it is told to keep, and drops the heavy ones instead", () => {
    const g = growthOf([page(YOU, [1]), ...heavy, ...light], undefined, 10, new Set(["n1", "n2"]));
    const ids = g.nodes.map((n) => n.id);
    expect(ids).toContain("n1");
    expect(ids).toContain("n2");
    expect(ids).toContain(YOU);
    expect(g.nodes).toHaveLength(10);
  });
  it("keeps what it can when there are more to keep than room", () => {
    const g = growthOf([page(YOU, [1]), ...heavy, ...light], undefined, 3, new Set(heavy.map((p) => p.id)));
    expect(g.nodes).toHaveLength(3);
    expect(g.nodes.map((n) => n.id)).not.toContain("n1");
  });
});

describe("growthOf", () => {
  const pages = [
    page(YOU, [5 * DAY], ["ana", "bea"]),
    page("ana", [3 * DAY, 9 * DAY], [YOU, "bea", "casa"]),
    page("bea", [7 * DAY], [YOU, "ana"]),
    page("casa", [2 * DAY], ["ana"]),
    page("solo", [11 * DAY]),
  ];
  const g = growthOf(pages);

  it("puts you first and the rest in the order they were born", () => {
    expect(g.nodes.map((n) => n.id)).toEqual([YOU, "casa", "ana", "bea", "solo"]);
    expect(g.nodes[0].centre).toBe(true);
    expect(g.nodes.slice(1).every((n) => !n.centre)).toBe(true);
  });

  it("is born at the earliest line", () => {
    expect(g.nodes[g.index.get("ana") as number].born).toBe(3 * DAY);
    expect(bornOf(page("x", [9, 4, 6]))).toBe(4);
    // a page with no line is born when it was created, or last touched
    expect(bornOf({ ...page("y", []), createdAt: 77, at: 99 })).toBe(77);
    expect(bornOf({ ...page("y", []), at: 99 })).toBe(99);
  });

  it("has each connection once, born when the later of its pages is", () => {
    expect(g.edges).toHaveLength(4);
    for (const e of g.edges) {
      expect(e.a).toBeLessThan(e.b);
      expect(e.born).toBe(Math.max(g.nodes[e.a].born, g.nodes[e.b].born));
    }
    const bea = g.index.get("bea") as number;
    const ana = g.index.get("ana") as number;
    const link = g.edges.find((e) => e.a === Math.min(bea, ana) && e.b === Math.max(bea, ana));
    expect(link?.born).toBe(7 * DAY);
  });

  it("lists connections by birth and never before the node that completes them", () => {
    for (let i = 1; i < g.edges.length; i++) expect(g.edges[i].born).toBeGreaterThanOrEqual(g.edges[i - 1].born);
  });

  it("ignores a connection to a page that is not here", () => {
    const h = growthOf([page(YOU, [1], ["nobody", "ana"]), page("ana", [2], [YOU])]);
    expect(h.edges).toHaveLength(1);
  });

  it("carries a name, a kind and a weight, and none of a line's words", () => {
    const text = JSON.stringify(g.nodes);
    expect(text).not.toContain("never shown");
    expect(g.nodes[0].weight).toBe(1);
    const none = { lines: [], links: [] };
    expect(weightOf({ id: "a", importance: 80, ...none })).toBe(0.8);
    expect(weightOf({ id: "a", importance: 400, ...none })).toBe(1);
    // with no importance set, what a page holds and touches stands in, between a fifth and nine tenths
    expect(weightOf({ id: "a", ...none })).toBeCloseTo(0.2);
    const busy = page("b", [1, 2, 3, 4, 5, 6, 7, 8], ["x", "y", "z", "u", "v", "w"]);
    expect(weightOf(busy)).toBeCloseTo(0.9);
    expect(weightOf(page("c", [1, 2], ["x"]))).toBeGreaterThan(0.2);
  });

  it("uses the short name where a page has one", () => {
    expect(growthOf([page(YOU, [1]), page("a", [2], [], { short: "Ann" })]).nodes[1].label).toBe("Ann");
  });

  it("draws a world with no you, with nothing at the centre", () => {
    const h = growthOf([page("a", [5]), page("b", [3], ["a"])]);
    expect(h.nodes.map((n) => n.id)).toEqual(["b", "a"]);
    expect(h.nodes.some((n) => n.centre)).toBe(false);
    expect(h.edges).toHaveLength(1);
  });

  describe("scope", () => {
    const chain = [
      page(YOU, [1], ["a", "b", "c", "d"]),
      page("a", [2], [YOU, "b"]),
      page("b", [3], [YOU, "a", "c"]),
      page("c", [4], [YOU, "b", "d"]),
      page("d", [5], [YOU, "c", "e"]),
      page("e", [6], ["d"]),
    ];
    it("holds the page and what is within its hops, never going on through you", () => {
      const one = growthOf(chain, { pageId: "a", hops: 1 });
      expect(one.nodes.map((n) => n.id).sort()).toEqual(["a", "b", YOU].sort());
      const two = growthOf(chain, { pageId: "a", hops: 2 });
      expect(two.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c", YOU].sort());
      // e is far from a, and only reachable through d, which you link to
      expect(two.index.has("e")).toBe(false);
    });
    it("puts the scoped page at the centre", () => {
      const two = growthOf(chain, { pageId: "b", hops: 2 });
      expect(two.nodes[0].id).toBe("b");
      expect(two.nodes[0].centre).toBe(true);
      expect(two.nodes.filter((n) => n.centre)).toHaveLength(1);
    });
    it("is the whole graph for a page that is not here", () => {
      expect(growthOf(chain, { pageId: "zzz", hops: 2 }).nodes).toHaveLength(6);
    });
  });

  describe("the cap", () => {
    const many = [page(YOU, [1]), ...Array.from({ length: 20 }, (_, i) => page(`p${i}`, [10 + i], [YOU], { importance: i * 5 }))];
    it("keeps the heaviest and counts the rest", () => {
      const h = growthOf(many, undefined, 11);
      expect(h.nodes).toHaveLength(11);
      expect(h.hidden).toBe(10);
      expect(h.nodes.some((n) => n.id === "p19")).toBe(true);
      expect(h.nodes.some((n) => n.id === "p0")).toBe(false);
      // and the connections to the ones left out go with them
      expect(h.edges.every((e) => e.a < 11 && e.b < 11)).toBe(true);
    });
    it("holds 1,500 by default", () => {
      expect(MAX_NODES).toBe(1500);
      expect(growthOf(syntheticPages(1700)).nodes).toHaveLength(1500);
    });
  });
});

describe("replayTimes", () => {
  const g = growthOf(syntheticPages(300));
  const t = replayTimes(g, 8000);
  it("starts with you and spreads the rest between a lead-in and a tail", () => {
    expect(t.node[0]).toBe(0);
    expect(t.node[1]).toBeGreaterThanOrEqual(LEAD);
    expect(t.node[t.node.length - 1]).toBeCloseTo(8 - TAIL, 5);
    expect(t.total).toBe(8);
  });
  it("never goes back, and a connection comes after both its pages", () => {
    for (let i = 1; i < t.node.length; i++) expect(t.node[i]).toBeGreaterThanOrEqual(t.node[i - 1]);
    g.edges.forEach((e, i) => expect(t.edge[i]).toBeGreaterThan(Math.max(t.node[e.a], t.node[e.b])));
  });
  it("is by rank: a year and a week play in the same time", () => {
    const week = growthOf(syntheticPages(300, 7, Date.UTC(2026, 0, 1), 7));
    expect(replayTimes(week, 8000).node).toEqual(t.node);
  });
  it("eases, never stalling and never jumping", () => {
    expect(eased(0)).toBe(0);
    expect(eased(1)).toBeCloseTo(1);
    expect(eased(-3)).toBe(0);
    for (let i = 1; i <= 100; i++) {
      const d = eased(i / 100) - eased((i - 1) / 100);
      expect(d).toBeGreaterThan(0.002);
      expect(d).toBeLessThan(0.025);
    }
  });
  it("is the same every time", () => {
    expect(replayTimes(growthOf(syntheticPages(300)), 8000)).toEqual(t);
  });
});
