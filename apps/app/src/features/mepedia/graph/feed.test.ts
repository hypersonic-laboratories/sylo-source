import { describe, expect, it } from "vitest";

import type { PageEntry } from "../pages/source";
import { YOU } from "../types";

import { KIND_ORDER, LABEL_MAX, LABELS, labelWords, makeFeed } from "./feed";
import { growthOf } from "./growth";
import { syntheticPages } from "./synthetic";

const live = { mode: "live", durationMs: 8000, reduced: false } as const;
const replay = { mode: "playback", durationMs: 8000, reduced: false } as const;

function plus(pages: PageEntry[], id: string, to: string[], at: number): PageEntry[] {
  const add: PageEntry = {
    id,
    kind: "place",
    name: id,
    ring: 2,
    lines: [{ id: `${id}0`, text: "", at }],
    links: to.map((t) => ({ to: t })),
    at,
    second: "",
    preview: "",
  };
  return [...pages.map((p) => (to.includes(p.id) ? { ...p, links: [...p.links, { to: id }] } : p)), add];
}

describe("the feed", () => {
  it("sends everything the first time, warm in a live graph", () => {
    const g = growthOf(syntheticPages(40));
    const load = makeFeed().next(g, live, "a");
    expect(load?.reset).toBe(true);
    expect(load?.warm).toBe(true);
    expect(load?.nodes).toHaveLength(g.nodes.length * 4);
    expect(load?.edges).toHaveLength(g.edges.length * 2);
  });

  it("sends nothing when nothing changed", () => {
    const feed = makeFeed();
    const g = growthOf(syntheticPages(40));
    feed.next(g, live, "a");
    expect(feed.next(g, live, "a")).toBeNull();
    expect(feed.next(growthOf(syntheticPages(40)), live, "a")).toBeNull();
  });

  it("sends only the new page and its connections when a page arrives, queued for now", () => {
    const feed = makeFeed();
    const pages = syntheticPages(40);
    feed.next(growthOf(pages), live, "a");
    const load = feed.next(growthOf(plus(pages, "new", ["p3", "p9"], Date.UTC(2027, 0, 1))), live, "a");
    expect(load?.reset).toBe(false);
    expect(load?.warm).toBe(false);
    expect(load?.nodes).toHaveLength(4);
    expect(load?.nodes[2]).toBe(-1);
    expect(load?.edges).toHaveLength(4);
    expect(load?.edges[1]).toBe(feed.indexOf("new"));
    expect(load?.patch).toEqual([]);
  });

  it("sends a connection that appears between pages it already holds", () => {
    const feed = makeFeed();
    const pages = syntheticPages(40);
    feed.next(growthOf(pages), live, "a");
    const more = pages.map((p) =>
      p.id === "p2" ? { ...p, links: [...p.links, { to: "p30" }] } : p.id === "p30" ? { ...p, links: [...p.links, { to: "p2" }] } : p,
    );
    const load = feed.next(growthOf(more), live, "a");
    expect(load?.nodes).toHaveLength(0);
    expect(load?.edges).toHaveLength(2);
  });

  it("sends a changed weight as a patch", () => {
    const feed = makeFeed();
    const pages = syntheticPages(20);
    feed.next(growthOf(pages), live, "a");
    const load = feed.next(growthOf(pages.map((p) => (p.id === "p4" ? { ...p, importance: 99 } : p))), live, "a");
    expect(load?.patch).toEqual([feed.indexOf("p4"), 0.99]);
  });

  it("starts again on a new key, and when a page goes away", () => {
    const feed = makeFeed();
    const pages = syntheticPages(20);
    feed.next(growthOf(pages), live, "a");
    expect(feed.next(growthOf(pages), live, "b")?.reset).toBe(true);
    const fewer = pages.filter((p) => p.id !== "p4").map((p) => ({ ...p, links: p.links.filter((l) => l.to !== "p4") }));
    const load = feed.next(growthOf(fewer), live, "b");
    expect(load?.reset).toBe(true);
    expect(feed.indexOf("p4")).toBe(-1);
    expect(load?.nodes).toHaveLength(fewer.length * 4);
  });

  it("gives a replay its pages' times, none warm", () => {
    const g = growthOf(syntheticPages(50));
    const load = makeFeed().next(g, replay, "r");
    expect(load?.warm).toBe(false);
    const due = (load?.nodes ?? []).filter((_, i) => i % 4 === 2);
    expect(due[0]).toBe(0);
    expect(due[due.length - 1]).toBeGreaterThan(5);
    for (let i = 1; i < due.length; i++) expect(due[i]).toBeGreaterThanOrEqual(due[i - 1]);
  });

  it("asks for the layout to be settled first under reduced motion, in a replay, and so is a live graph", () => {
    const g = growthOf(syntheticPages(50));
    expect(makeFeed().next(g, { ...replay, reduced: true }, "r")?.settle).toBe(true);
    const l = makeFeed().next(g, { ...live, reduced: true }, "r");
    expect(l?.settle).toBe(true);
    expect(l?.reduced).toBe(true);
  });

  it("numbers kinds, and names the few that matter most and the picked", () => {
    const g = growthOf(syntheticPages(80));
    const feed = makeFeed();
    const load = feed.next(g, live, "a");
    expect(load?.labels).toHaveLength(LABELS);
    expect(load?.labels?.[0].i).toBe(feed.indexOf(YOU));
    expect(new Set(load?.nodes.filter((_, i) => i % 4 === 0)).size).toBeLessThanOrEqual(KIND_ORDER.length);
    const light = g.nodes.filter((n) => !n.centre).sort((a, b) => a.weight - b.weight)[0];
    const picked = feed.next(g, { ...live, selected: light.id }, "a");
    expect(picked?.labels).toHaveLength(LABELS + 1);
    expect(picked?.labels?.some((l) => l.text === light.label)).toBe(true);
    expect(feed.next(g, { ...live, selected: light.id }, "a")).toBeNull();
  });

  it("sends only names", () => {
    const g = growthOf(syntheticPages(30).map((p) => ({ ...p, lines: p.lines.map((l) => ({ ...l, text: "SECRET-WORDS" })) })));
    const load = makeFeed().next(g, live, "a");
    expect(JSON.stringify(load)).not.toContain("SECRET");
  });
});

describe("the words under a page on the graph", () => {
  it("leaves a name that fits and cuts a long one at a word", () => {
    expect(labelWords("Casa Lume")).toBe("Casa Lume");
    expect(labelWords("Renovating the old Alentejo farmhouse phase two")).toBe("Renovating the old…");
    expect(labelWords("Renovating the old Alentejo farmhouse phase two").length).toBeLessThanOrEqual(LABEL_MAX);
    expect(labelWords("Supercalifragilisticexpialidocious")).toBe("Supercalifragilisticexp…");
  });
});
