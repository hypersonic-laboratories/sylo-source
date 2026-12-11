import { describe, expect, it } from "vitest";

import { readFileSync } from "../../../ui/headlessChrome.ts";

/** Every screen that draws the graph, and the element it puts under a boundary: a fault in a graph stops at the graph (GraphBoundary), on each of them. */
const SCREENS: ReadonlyArray<readonly [file: string, element: string]> = [
  ["graph/FullGraph.tsx", "GpuGraph"],
  ["graph/GrowScreen.tsx", "GrowGraph"],
  // the card's stage holds the graph and the hooks that follow the person's view and taps
  ["tab/Parts.tsx", "GraphStage"],
  ["growth/GrowthGraph.tsx", "GrowGraph"],
];

describe("the graph fails alone", () => {
  for (const [file, element] of SCREENS) {
    it(`${file} draws every ${element} inside a GraphBoundary`, () => {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      const draws = [...source.matchAll(new RegExp(`<${element}\\b`, "g"))].map((m) => m.index ?? 0);
      expect(draws.length, "this screen draws no graph; drop it from the list").toBeGreaterThan(0);
      for (const at of draws) {
        const opens = [...source.slice(0, at).matchAll(/<GraphBoundary\b/g)].length;
        const closes = [...source.slice(0, at).matchAll(/<\/GraphBoundary>/g)].length;
        expect(opens - closes, `a ${element} at offset ${at} of ${file} is outside any GraphBoundary`).toBeGreaterThan(0);
      }
    });
  }
});
