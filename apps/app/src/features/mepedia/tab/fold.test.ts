import { describe, expect, it } from "vitest";

import { FOLD_BAND, FOLD_LEAD, foldedAt, graphGate } from "./fold";
import { columnsOf, graphHeightOf, layoutOf, wideGraphHeightOf } from "./layout";

describe("the fold: the graph becomes a strip once the lists have scrolled past it", () => {
  const bottom = 400;
  const edge = bottom - FOLD_LEAD;
  it("is the full graph at the top and a strip well past its bottom edge", () => {
    expect(foldedAt(0, bottom, false)).toBe(false);
    expect(foldedAt(edge + FOLD_BAND + 1, bottom, false)).toBe(true);
    expect(foldedAt(2000, bottom, false)).toBe(true);
  });
  it("keeps what it was inside the band, so a resting finger never flickers it", () => {
    expect(foldedAt(edge, bottom, true)).toBe(true);
    expect(foldedAt(edge, bottom, false)).toBe(false);
    expect(foldedAt(edge + FOLD_BAND, bottom, true)).toBe(true);
    expect(foldedAt(edge - FOLD_BAND, bottom, false)).toBe(false);
  });
  it("unfolds when the page scrolls back up", () => {
    expect(foldedAt(edge - FOLD_BAND - 1, bottom, true)).toBe(false);
    expect(foldedAt(0, bottom, true)).toBe(false);
  });
  it("never folds before the graph has been measured", () => {
    expect(foldedAt(900, 0, false)).toBe(false);
  });
});

describe("the layouts, by the page's width", () => {
  it("390 and 360 are phones, 820 a tablet, 1024 and up wide", () => {
    expect(layoutOf(360 - 32)).toBe("phone");
    expect(layoutOf(390 - 32)).toBe("phone");
    // 820 less the sidebar (65) and the side padding (64)
    expect(layoutOf(820 - 65 - 64)).toBe("tablet");
    expect(layoutOf(1024 - 65 - 64)).toBe("wide");
    expect(layoutOf(1096)).toBe("wide");
  });
  it("the single column's graph grows with the window within bounds", () => {
    expect(graphHeightOf("phone", 640)).toBe(220);
    expect(graphHeightOf("phone", 844)).toBe(253);
    expect(graphHeightOf("phone", 2000)).toBe(300);
    expect(graphHeightOf("tablet", 1180)).toBe(425);
  });
  it("the wide columns fill the frame and keep the lists readable", () => {
    for (const w of [840, 896, 1024, 1096]) {
      const c = columnsOf(w);
      expect(c.left + c.gap + c.right).toBe(w);
      expect(c.right).toBeGreaterThanOrEqual(360);
      expect(c.right).toBeLessThanOrEqual(480);
      expect(c.left).toBeGreaterThan(c.right);
    }
  });
  it("the wide graph stays between 360 and 860 tall before it is measured", () => {
    expect(wideGraphHeightOf(500)).toBe(360);
    expect(wideGraphHeightOf(900)).toBe(710);
    expect(wideGraphHeightOf(1600)).toBe(860);
  });
});

describe("the graph's frame loop", () => {
  it("runs only while the tab is in front and the picture is not folded away", () => {
    expect(graphGate({ screenFocused: true, folded: false })).toEqual({ focused: true, paused: false });
    expect(graphGate({ screenFocused: false, folded: false })).toEqual({ focused: false, paused: false });
    expect(graphGate({ screenFocused: true, folded: true })).toEqual({ focused: true, paused: true });
    expect(graphGate({ screenFocused: false, folded: true })).toEqual({ focused: false, paused: true });
  });
});
