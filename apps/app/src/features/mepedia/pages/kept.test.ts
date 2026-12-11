// A page your Sylo already kept for a subject its notes no longer make a page of: drawn only while the person has a stake in it (./derived
// `keepsPage`), as the edge's pass keeps it, so a one-off plan the old rules made a page of is a fact again and a page they rated stays.

import { subjectKey } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";
import { derivedEntries } from "./derived";
import type { ArticleRead } from "./source";

const NOW = Date.UTC(2026, 9, 18, 12);
const TRIP = { name: "Lisbon", kind: "place" as const };
// one note about a place: the notes alone make no page of it
const NOTES = [{ id: "n1", text: "You plan a trip to Lisbon next spring", at: NOW - 60_000, about: [TRIP] }];
const read = {
  store: "s1",
  page: "p1",
  address: "place/lisbon",
  title: "Lisbon",
  article: "Lisbon is a city.[^n1]",
  version: 1,
  by: "sylo" as const,
  at: NOW,
  pins: 0,
  conflicts: 0,
} as ArticleRead;

const names = (articles?: Parameters<typeof derivedEntries>[3]) => derivedEntries(NOTES, NOW, undefined, articles).map((page) => page.name);

describe("a page kept before, whose notes make no page now", () => {
  const key = subjectKey("Lisbon");
  const held = (theirs: boolean | undefined) => ({
    written: (each: string) => (each === key ? read : undefined),
    keyOf: () => undefined,
    kept: (each: string) => (each === key && theirs !== undefined ? { theirs } : undefined),
  });

  it("is not drawn when your Sylo wrote it and the person has no stake in it: the fact stays on theirs", () => {
    expect(names()).not.toContain("Lisbon");
    expect(names(held(false))).not.toContain("Lisbon");
  });

  it("is drawn when the person wrote it, set how much it matters or pinned a claim", () => {
    expect(names(held(true))).toContain("Lisbon");
  });

  it("is not drawn when no page is kept for it", () => {
    expect(names(held(undefined))).not.toContain("Lisbon");
  });

  it("is drawn from its article where the source cannot say whose it is, as it was", () => {
    expect(names({ written: (each) => (each === key ? read : undefined), keyOf: () => undefined })).toContain("Lisbon");
  });
});
