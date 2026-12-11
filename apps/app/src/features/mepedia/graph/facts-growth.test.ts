import { describe, expect, it } from "vitest";

import type { FrontFact } from "../front/new-view";
import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import { YOU } from "../types";
import { FINE_MAX } from "./batches";
import { factNodeId, factsGrowthOf, fineName, isFactNode, KEPT_KIND, MAX_FACTS } from "./facts-growth";
import { LABELS, makeFeed } from "./feed";
import { applyLoad, emptyLoad, makeSim } from "./force";
import { fullGraphFacts } from "./full-view";
import { growthOf } from "./growth";
import { loadInto, makeState, resize, tick } from "./state";

function page(id: string, kind: Kind = "person", to: string[] = []): PageEntry {
  return {
    id,
    kind,
    name: id.toUpperCase(),
    ring: 2,
    lines: [{ id: `${id}0`, text: "x", at: 5 }],
    links: to.map((t) => ({ to: t })),
    at: 5,
    second: "",
    preview: "",
  };
}

function fact(key: string, p: PageEntry | undefined, at: number, sensitive = false): FrontFact {
  return { key, lineId: key, text: `words of ${key}`, at, sensitive, ...(p === undefined ? {} : { page: p }) };
}

const you = page(YOU);
const mum = page("mum", "person", [YOU]);
const cafe = page("cafe", "place", [YOU, "mum"]);
const pages = [you, mum, cafe];

describe("factsGrowthOf: every fact is a node", () => {
  it("draws the pages and a node a fact, each fact hung from its page", () => {
    const facts = [fact("a", mum, 10), fact("b", mum, 11), fact("c", cafe, 12)];
    const g = factsGrowthOf(pages, facts);
    expect(g.nodes.length).toBe(pages.length + facts.length);
    const at = (id: string) => g.index.get(id) as number;
    const linked = (a: string, b: string) => g.edges.some((e) => (e.a === at(a) && e.b === at(b)) || (e.a === at(b) && e.b === at(a)));
    expect(linked(factNodeId("a"), "mum")).toBe(true);
    expect(linked(factNodeId("c"), "cafe")).toBe(true);
    expect(linked(factNodeId("a"), "cafe")).toBe(false);
    // the pages keep the connections the pages graph draws
    expect(linked("cafe", "mum")).toBe(true);
  });

  it("hangs a fact on no page, and a sensitive one, from you, in a neutral kind", () => {
    const g = factsGrowthOf(pages, [fact("kept", undefined, 10), fact("secret", mum, 11, true)]);
    const centre = g.index.get(YOU) as number;
    for (const key of ["kept", "secret"]) {
      const n = g.index.get(factNodeId(key)) as number;
      expect(g.edges.some((e) => (e.a === centre && e.b === n) || (e.a === n && e.b === centre))).toBe(true);
      expect(g.nodes[n].kind).toBe(KEPT_KIND);
    }
  });

  it("colours a fact by its page's kind and gives it its words as a fine name", () => {
    const g = factsGrowthOf(pages, [fact("c", cafe, 12)]);
    const n = g.nodes[g.index.get(factNodeId("c")) as number];
    expect(n.kind).toBe("place");
    expect(n.label).toBe("words of c");
    expect(n.fine).toBe(true);
  });

  it("gives a sensitive fact no words at all", () => {
    const g = factsGrowthOf(pages, [fact("s", mum, 12, true)]);
    expect(JSON.stringify(g.nodes)).not.toContain("words of");
    const load = makeFeed().next(g, { mode: "live", durationMs: 8000, reduced: false }, "facts");
    expect(JSON.stringify(load?.fine)).not.toContain("words of");
    expect(JSON.stringify(load?.labels)).not.toContain("words of");
  });

  it("folds a long fact's words into one short line", () => {
    expect(fineName("  a   very\n long fact about nothing in particular at all  ")).toBe("a very long fact about…");
    expect(fineName("short")).toBe("short");
  });

  it("shows fine names only once zoomed in, only where there is room, and never as one of the always-drawn names", () => {
    const facts = Array.from({ length: 400 }, (_, i) => fact(`f${i}`, i % 2 === 0 ? mum : cafe, 100 + i));
    const g = factsGrowthOf(pages, facts);
    const load = makeFeed().next(g, { mode: "live", durationMs: 8000, reduced: true }, "facts");
    const s = makeState();
    resize(s, 390, 600);
    if (load) loadInto(s, load);
    for (let f = 0; f < 400; f++) tick(s, 1 / 60);
    expect(s.sim.labels.length).toBeLessThanOrEqual(LABELS);
    expect(s.sim.labels.every((l) => !l.text.startsWith("words of"))).toBe(true);
    expect(s.sim.fine).toHaveLength(400);
    s.auto = false;
    s.cam.k = 0.5;
    s.dirty = true;
    const far = tick(s, 1 / 60);
    expect(far?.labels.filter((l) => l.text.startsWith("words of"))).toHaveLength(0);
    s.cam.k = 2.4;
    s.cam.tx = 0;
    s.cam.ty = 0;
    s.dirty = true;
    const near = tick(s, 1 / 60);
    const fine = (near?.labels ?? []).filter((l) => l.text.startsWith("words of"));
    expect(fine.length).toBeGreaterThan(0);
    expect(fine.length).toBeLessThanOrEqual(FINE_MAX);
    const all = near?.labels ?? [];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const apart = Math.abs(all[i].x - all[j].x) >= (all[i].w + all[j].w) / 2 + 4 || Math.abs(all[i].y - all[j].y) >= 14;
        expect(apart).toBe(true);
      }
  });

  it("holds 470 facts and puts each edge after the nodes it joins", () => {
    const facts = Array.from({ length: 470 }, (_, i) => fact(`f${i}`, i % 3 === 0 ? mum : i % 3 === 1 ? cafe : undefined, 100 + i));
    const g = factsGrowthOf(pages, facts);
    expect(g.nodes.length).toBe(473);
    expect(g.nodes.filter((n) => isFactNode(n.id)).length).toBe(470);
    for (const e of g.edges) expect(e.a).toBeLessThan(e.b);
  });

  it("keeps the newest facts past the cap and counts what it left out", () => {
    const facts = Array.from({ length: MAX_FACTS + 10 }, (_, i) => fact(`f${i}`, mum, i));
    const g = factsGrowthOf(pages, facts, 5000);
    expect(g.nodes.filter((n) => isFactNode(n.id)).length).toBe(MAX_FACTS);
    expect(g.index.has(factNodeId("f0"))).toBe(false);
    expect(g.index.has(factNodeId(`f${MAX_FACTS + 9}`))).toBe(true);
    expect(g.hidden).toBe(10);
  });

  it("is a graph the simulation takes as it is, and a page's graph is the same without facts", () => {
    const g = factsGrowthOf(pages, [fact("a", mum, 10)]);
    const load = makeFeed().next(g, { mode: "live", durationMs: 8000, reduced: false }, "facts");
    const sim = makeSim();
    applyLoad(sim, load ?? emptyLoad());
    expect(sim.n).toBe(4);
    expect(factsGrowthOf(pages, []).nodes.map((n) => n.id)).toEqual(growthOf(pages).nodes.map((n) => n.id));
  });
});

describe("fullGraphFacts: the group picked", () => {
  const facts = [fact("a", mum, 1), fact("c", cafe, 2), fact("k", undefined, 3), fact("s", mum, 4, true)];
  it("keeps every fact for no group", () => {
    expect(fullGraphFacts(facts, pages, null)).toHaveLength(4);
  });
  it("keeps only the facts on the pages shown for a group", () => {
    expect(fullGraphFacts(facts, [you, cafe], "places").map((f) => f.key)).toEqual(["c"]);
  });
});

describe("factsGrowthOf: a larger room for facts", () => {
  it("keeps the newest facts up to the room it is given, past the pages graph's own", () => {
    const many = Array.from({ length: MAX_FACTS + 300 }, (_, i) => fact(`f${i}`, mum, 100 + i));
    const small = factsGrowthOf(pages, many);
    const big = factsGrowthOf(pages, many, 100000, MAX_FACTS + 300);
    expect(small.nodes.length).toBeLessThan(big.nodes.length);
    expect(big.nodes.filter((n) => isFactNode(n.id)).length).toBe(MAX_FACTS + 300);
    expect(big.hidden).toBe(0);
  });
});
