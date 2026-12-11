import { describe, expect, it } from "vitest";

import { layout } from "../design/tokens";
import { columnStart, FRAME, frameGeometry, stageColumn } from "./frame-geometry";

// Beside the sidebar (the desktop shell) the page's column is 768, centred on the page; a phone, a foldable, a tablet and the phone-width web fill the window.
const beside = (windowW: number, split = false) => frameGeometry({ windowW, main: windowW - 65, sidebar: true, split });
const alone = (windowW: number, split = false) => frameGeometry({ windowW, main: windowW, sidebar: false, split });

describe("the page frame beside the sidebar", () => {
  it("gives a page column of layout.page on a wide window, not the old 640", () => {
    for (const w of [1280, 1440, 1920, 2560]) expect(beside(w).columnWidth).toBe(layout.page);
    expect(layout.page).toBe(768);
  });

  it("keeps the old 640, centred, in a window narrower than FRAME.wideAt (a tablet held upright)", () => {
    expect(beside(700).columnWidth).toBe(700 - 65 - 2 * FRAME.gutter);
    expect(beside(820).columnWidth).toBe(layout.prose);
    expect(beside(820).columnMax).toBe(layout.prose);
    expect(beside(FRAME.wideAt - 1).columnWidth).toBe(layout.prose);
  });

  it("gives the column layout.page from FRAME.wideAt", () => {
    expect(beside(FRAME.wideAt).columnWidth).toBe(layout.page);
    expect(beside(FRAME.wideAt).columnMax).toBe(layout.page);
  });

  it("keeps the frame as wide as Today's two columns and Today's split", () => {
    expect(beside(1920).width).toBe(FRAME.maxWidth);
    expect(beside(1920, true).twoColumns).toBe(true);
    expect(beside(1920, true).columnWidth).toBe(FRAME.maxWidth);
    expect(beside(800, true).twoColumns).toBe(false);
  });
});

describe("the page frame where there is no sidebar", () => {
  it("is the whole window less one gutter a side on a phone, a foldable's inner screen, a tablet and the phone-width web", () => {
    for (const w of [360, 390, 599, 700, 840, 1024]) {
      const g = alone(w);
      expect(g.columnWidth).toBe(w - 2 * layout.gutter.compact);
      expect(g.width).toBe(w - 2 * layout.gutter.compact);
      expect(g.gutter).toBe(layout.gutter.compact);
      expect(g.shared).toBe(false);
    }
  });

  it("caps nothing: every width the same gutter, so the header's buttons sit on the content's edge", () => {
    expect(alone(840).columnMax).toBe(Number.POSITIVE_INFINITY);
    expect(alone(1600).columnWidth).toBe(1600 - 2 * layout.gutter.compact);
    expect(alone(840).gutter).toBe(alone(390).gutter);
  });

  it("keeps Today's two columns for a window that holds them, filling it", () => {
    expect(alone(1280, true).twoColumns).toBe(true);
    expect(alone(840, true).twoColumns).toBe(false);
  });
});

describe("columnStart", () => {
  it("centres the column in the stage, on the same axis as the stage", () => {
    for (const stage of [900, 1096, 1376, 1856]) {
      const left = columnStart(stage);
      const column = Math.min(layout.page, stage - 2 * FRAME.gutter);
      expect(left + column / 2).toBeCloseTo(stage / 2, 5);
    }
  });

  it("never goes under the gutter", () => {
    expect(columnStart(700)).toBe(FRAME.gutter);
    expect(columnStart(100)).toBe(FRAME.gutter);
  });
});

describe("stageColumn (the globe's header)", () => {
  const PANEL = 380;
  it("sits on the page's own axis where the panel leaves room, so the title does not move between segments", () => {
    const { start, width } = stageColumn(1855, PANEL);
    expect(width).toBe(layout.page);
    expect(start + width / 2).toBeCloseTo(1855 / 2, 5);
    expect(start + width).toBeLessThanOrEqual(1855 - PANEL - FRAME.gutter);
  });

  it("narrows symmetrically about the axis to clear the panel", () => {
    const { start, width } = stageColumn(1375, PANEL);
    expect(width).toBeLessThan(layout.page);
    expect(width).toBeGreaterThanOrEqual(FRAME.minHeader);
    expect(start + width / 2).toBeCloseTo(1375 / 2, 5);
    expect(start + width).toBeLessThanOrEqual(1375 - PANEL - FRAME.gutter + 1e-9);
  });

  it("centres in the stage the panel leaves when the axis cannot be kept", () => {
    const { start, width } = stageColumn(1000, PANEL);
    const stage = 1000 - PANEL;
    expect(width).toBe(stage - 2 * FRAME.gutter);
    expect(start + width / 2).toBeCloseTo(stage / 2, 5);
  });
});
