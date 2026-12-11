// The grown dev world (`?grow=<n>`) stands up as Mepedia's pages through the same derivation as any notes, and is what the growing graph
// is measured on: n pages in clusters, born in order, joined inside a cluster and a few across, the clusters joined by a bridge between hubs now and then.
import { describe, expect, it } from "vitest";

import { GROW_WORLD, growNotes, standInGrow } from "../pages/dev-worlds";
import { YOU } from "../types";
import { growthOf, replayTimes } from "./growth";

const NOW = Date.UTC(2026, 9, 23, 12);

describe("the grown world", () => {
  it.each([300, 1000])("makes %i pages, each one a page, with more connections than pages", (n) => {
    const state = standInGrow(n, NOW).pages.getState();
    const pages = state.pages;
    expect(pages.filter((p) => p.id !== YOU)).toHaveLength(n);
    const g = growthOf(pages);
    expect(g.hidden).toBe(0);
    expect(g.nodes.length).toBe(n + 1);
    expect(g.edges.length).toBeGreaterThan(n);
    // born in order over most of the 300 days, so a replay has something to play
    const born = g.nodes.slice(1).map((x) => x.born);
    expect(born[born.length - 1] - born[0]).toBeGreaterThan(250 * 86_400_000);
    // a spread of weights, so the discs differ
    expect(new Set(g.nodes.map((x) => Math.round(x.weight * 4))).size).toBeGreaterThan(3);
    expect(replayTimes(g, 8000).node.length).toBe(n + 1);
  });

  it("is the same world every time, and has no sensitive line", () => {
    expect(growNotes(120, NOW)).toEqual(growNotes(120, NOW));
    expect(growNotes(120, NOW).some((note) => note.sensitive === true)).toBe(false);
  });

  it("reads like a Mepedia: many different lines, each naming its page", () => {
    const notes = growNotes(200, NOW);
    expect(new Set(notes.map((note) => note.text)).size).toBeGreaterThan(60);
    for (const note of notes) expect(note.text).toContain(note.about?.[0].name ?? "never");
  });

  it("is named grow-<n> and no other word is", () => {
    expect(GROW_WORLD.exec("grow-300")?.[1]).toBe("300");
    expect(GROW_WORLD.test("grow-")).toBe(false);
    expect(GROW_WORLD.test("grow-12345")).toBe(false);
    expect(GROW_WORLD.test("sixty")).toBe(false);
  });
});
