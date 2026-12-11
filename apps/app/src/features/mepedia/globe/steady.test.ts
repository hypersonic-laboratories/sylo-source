// The pages the globe is made from (./steady): the same list while nothing the globe draws changed, so an article read, a fact's source
// or a newer preview never makes a new globe model (on the phones: a new picture worklet and new gesture handlers, mid-drag).
import { describe, expect, it } from "vitest";

import type { PageEntry } from "../pages/source";
import { YOU } from "../types";

import { sameForGlobe, steadyPages } from "./steady";

const page = (id: string, more: Partial<PageEntry> = {}): PageEntry => ({
  id,
  kind: "person",
  name: id,
  ring: 1,
  lines: [],
  links: [],
  at: 0,
  second: "Friend",
  preview: "",
  ...more,
});

/** The list a backend works out again: every page a new object, the same in all it says. */
const again = (pages: readonly PageEntry[]) => pages.map((p) => ({ ...p, links: p.links.map((l) => ({ ...l })), lines: [...p.lines] }));

describe("the pages the globe keeps", () => {
  const kept = [page(YOU, { ring: 1 }), page("ana", { links: [{ to: YOU }], importance: 70 }), page("lisbon", { kind: "place" })];

  it("keep the same list for a list worked out again with nothing the globe draws changed", () => {
    const next = again(kept);
    expect(next).not.toBe(kept);
    expect(steadyPages(kept, next)).toBe(kept);
    expect(steadyPages(kept, kept)).toBe(kept);
  });

  it("keep it while only what the globe never draws moves: lines, an article, a preview, when it was last touched", () => {
    const next = again(kept).map((p) => ({
      ...p,
      lines: [{ id: "n1", text: "Ana runs", at: 5 }],
      preview: "Ana runs",
      at: 99,
      article: { lead: "Ana is a friend." } as unknown as PageEntry["article"],
    }));
    expect(steadyPages(kept, next)).toBe(kept);
  });

  it("take the new list where the globe would draw it differently", () => {
    const changes: ((p: PageEntry) => PageEntry)[] = [
      (p) => ({ ...p, name: `${p.name} Souza` }),
      (p) => ({ ...p, short: "A" }),
      (p) => ({ ...p, ring: 2 }),
      (p) => ({ ...p, kind: "place" }),
      (p) => ({ ...p, role: "Sister" }),
      (p) => ({ ...p, second: "Colleague" }),
      (p) => ({ ...p, importance: 10 }),
      // the id your Sylo gave the page is where its picture is kept: a list that has it replaces one that had not, or the disc keeps its letter
      (p) => ({ ...p, serverId: "AAAAAAAAAAAAAAAAAAAAAA" }),
      (p) => ({ ...p, links: [{ to: "lisbon" }] }),
      (p) => ({ ...p, links: [] }),
      (p) => ({ ...p, photo: { file: 7 } as unknown as PageEntry["photo"] }),
    ];
    for (const change of changes) {
      const next = again(kept).map((p) => (p.id === "ana" ? change(p) : p));
      expect(sameForGlobe(kept, next)).toBe(false);
      expect(steadyPages(kept, next)).toBe(next);
    }
  });

  it("take the new list for a page more, a page less or a new order", () => {
    expect(steadyPages(kept, [...again(kept), page("maya")])).not.toBe(kept);
    expect(steadyPages(kept, again(kept).slice(0, 2))).not.toBe(kept);
    expect(steadyPages(kept, again(kept).reverse())).not.toBe(kept);
  });
});
