import { describe, expect, it } from "vitest";

import { clusters, cutIndices, endedAt } from "./clamp.ts";
import vectors from "./clamp-vectors.json" with { type: "json" };
import { engineClamp, layText } from "./engineClamp.ts";

type Vector = { name: string; text: string; cols: number; limit: number; exact: boolean; expect: string; lines: number };
const all = vectors as Vector[];

/** Whether `shown` is `full` cut at a place the rule allows, closed with "…": one of the cut indices of some tier. */
const endsAtWord = (full: string, shown: string, tiers: number[]) => tiers.some((tier) => cutIndices(full, tier).some((i) => endedAt(full, i) === shown));

describe("the vectors the native text view is held to", () => {
  it("has about seventy, with every kind of cut in them", () => {
    expect(all.length).toBeGreaterThanOrEqual(60);
    expect(new Set(all.map((v) => v.name)).size).toBe(all.length);
    expect(all.filter((v) => v.expect === v.text).length).toBeGreaterThanOrEqual(3);
    expect(all.filter((v) => v.expect !== v.text).length).toBeGreaterThanOrEqual(50);
    expect(all.filter((v) => v.exact).length).toBeGreaterThanOrEqual(40);
  });

  for (const v of all) {
    it(`${v.name} (${v.cols} columns, ${v.limit} line${v.limit === 1 ? "" : "s"})`, () => {
      // the reference engine reproduces the file, so the file is its output and not a second opinion
      expect(engineClamp(v.text, v.cols, v.limit)).toBe(v.expect);
      // a text that fits is drawn whole; one that does not ends at a cut of clamp.ts with a closing "…" (or, for a word longer than the room, at the platform's letter)
      if (v.expect === v.text) {
        expect(layText(v.text, v.cols).length).toBeLessThanOrEqual(v.limit);
        return;
      }
      expect(layText(v.text, v.cols).length).toBeGreaterThan(v.limit);
      expect(v.expect.endsWith("…")).toBe(true);
      expect(layText(v.expect, v.cols).length).toBeLessThanOrEqual(v.limit);
      const head = v.expect.slice(0, -1);
      // the platform's own cut: a prefix of the text, cut at a letter, because no word fits the room
      expect(endsAtWord(v.text, v.expect, v.limit === 1 ? [0, 1, 2] : [0]) || v.text.startsWith(head)).toBe(true);
    });
  }
});

describe("the reference engine at every width", () => {
  const TITLES = [
    "a small hedgehog reading a tiny leather-bound book by a frosted window on a snowy evening",
    "Quarterly budget review with the finance team and the board, including the appendix on travel",
    "see https://example.com/a/very/long/path/to/somewhere/that/does/not/break and then some more words",
    "Invoice INV-2026-10-31-ACME-CORPORATION-0001 attached",
    "Supercalifragilisticexpialidocious antidisestablishmentarianism floccinaucinihilipilification words words",
  ];

  for (const title of TITLES) {
    it(`ends "${title.slice(0, 24)}…" at a word, in one to three lines, at every width`, () => {
      for (const limit of [1, 2, 3]) {
        for (let cols = 10; cols <= 40; cols++) {
          const where = `${limit} lines, ${cols} columns`;
          const shown = engineClamp(title, cols, limit);
          if (layText(title, cols).length <= limit) {
            expect(shown, where).toBe(title);
            continue;
          }
          expect(shown.endsWith("…"), where).toBe(true);
          const head = shown.slice(0, -1);
          // the platform's own cut where no place to cut fits the lines (a word wider than the room); otherwise a cut of the rule, and it fits
          if (!endsAtWord(title, shown, limit === 1 ? [0, 1, 2] : [0])) {
            expect(title.startsWith(head), `${where}: ${shown}`).toBe(true);
            continue;
          }
          expect(layText(shown, cols).length, where).toBeLessThanOrEqual(limit);
          // never inside a letter: the cut is a cluster boundary of the title
          const boundaries = new Set<number>([0]);
          let sum = 0;
          for (const c of clusters(title)) boundaries.add((sum += c.length));
          expect(boundaries.has(head.trimEnd().length), `${where}: split a letter`).toBe(true);
        }
      }
    });
  }

  it("grows by whole words as the room grows: a wider box never shows less of the title", () => {
    const title = TITLES[1] as string;
    let before = 0;
    for (let cols = 12; cols <= 60; cols++) {
      const shown = engineClamp(title, cols, 2);
      const kept = shown === title ? title.length : shown.length - 1;
      expect(kept, `${cols} columns`).toBeGreaterThanOrEqual(before);
      before = kept;
    }
  });
});
