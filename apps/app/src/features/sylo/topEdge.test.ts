import { describe, expect, it } from "vitest";

import { alphaAtPoints, drawnStops } from "../../ui/edgeFadeCurve";
import { EDGE_BUTTONS, EDGE_REST, EDGE_UNDER, edgeFade, edgeOpacity, pastRest } from "./topEdge";

describe("Your Sylo's top edge", () => {
  it("draws nothing at rest, so the avatar is uncovered", () => {
    expect(edgeOpacity(0)).toBe(0);
    expect(edgeOpacity(-30)).toBe(0); // pulled past the top
    expect(edgeOpacity(EDGE_REST)).toBe(0);
    expect(pastRest(0)).toBe(false);
    expect(pastRest(-12)).toBe(false);
  });

  it("comes in only as the page scrolls, and never starts opaque", () => {
    expect(pastRest(40)).toBe(true);
    expect(edgeOpacity(EDGE_REST + 18)).toBeCloseTo(0.5, 2);
    expect(edgeOpacity(400)).toBe(1);
  });

  it("holds the status bar and the whole band of the floating buttons opaque on every phone, so nothing scrolled under them shows between the Close and Settings buttons, then eases out below", () => {
    for (const top of [0, 24, 28, 47, 59]) {
      const { strip, height } = edgeFade(top);
      expect(strip).toBe(top + EDGE_BUTTONS);
      expect(height - strip).toBeGreaterThanOrEqual(EDGE_UNDER);
      const stops = drawnStops("top", strip, height);
      // every point down to the bottom of the buttons (top + 8 + 44) is fully covered
      for (const y of [0, 10, top - 1, top + 8, top + 30, top + 8 + 44 - 1]) expect(alphaAtPoints(Math.max(0, y), height, stops), `${top}:${y}`).toBe(1);
      expect(alphaAtPoints(height - 1, height, stops)).toBeLessThan(0.1);
    }
  });
});
