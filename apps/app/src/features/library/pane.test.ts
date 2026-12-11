// The Drive's browser stands in the page's column, and its details pane docks beside it only while something is picked.
import { describe, expect, it } from "vitest";

import { browserGeometry, paneAbout, paneWidth } from "./pane";

const at = (main: number, pane: boolean) => browserGeometry({ main, columnMax: 768, gutter: 32, scroll: 18, pane });

describe("the Drive's details pane", () => {
  it("is the wide width on a wide page and the narrow one on a narrower page", () => {
    expect(paneWidth(1440)).toBe(380);
    expect(paneWidth(1239)).toBe(340);
  });
});

describe("the Drive's browser on the desktop shell", () => {
  it("is the page's column with nothing picked, at every width: the title stands where every tab's does", () => {
    for (const main of [1000, 1083, 1364, 1563, 1855]) expect(at(main, false).column).toBe(768);
  });

  it("gives the open pane its room, and keeps the page's column where the page is wide enough for both", () => {
    expect(at(1083, true).column).toBe(1083 - 340 - 18 - 64);
    expect(at(1855, true).column).toBe(768);
  });

  it("keeps the open pane's column clear of what stands at the page's leading edge", () => {
    const g = browserGeometry({ main: 1204, columnMax: 768, gutter: 32, scroll: 18, pane: true, clear: 72 });
    expect(g.column).toBe(1204 - 340 - 18 - 144);
    expect(g.cols).toBe(4);
    // with nothing picked the column is the page's own, whatever stands there
    expect(browserGeometry({ main: 1204, columnMax: 768, gutter: 32, scroll: 18, pane: false, clear: 72 }).column).toBe(768);
  });

  it("never wraps the tiles into other rows when the pane opens: the columns are the same open and shut", () => {
    for (const main of [1000, 1083, 1240, 1364, 1855]) {
      // the website keeps its ▯ clear too, and still holds four
      expect(browserGeometry({ main, columnMax: 768, gutter: 32, scroll: 18, pane: true, clear: 72 }).cols).toBe(4);
      const shut = at(main, false);
      const open = at(main, true);
      expect(open.cols).toBe(shut.cols);
      expect(open.cols).toBe(4);
      expect(open.tile).toBeGreaterThanOrEqual(112);
      expect(shut.tile * shut.cols + shut.gap * (shut.cols - 1)).toBeLessThanOrEqual(shut.column + shut.outset * 2);
      expect(open.tile * open.cols + open.gap * (open.cols - 1)).toBeLessThanOrEqual(open.column + open.outset * 2);
    }
  });

  it("stands the grid out by a tile's own padding, so the faces end on the column's edges", () => {
    const g = at(1364, false);
    // four tiles and three gaps fill the column and the outset at each side: the first face starts on the column's edge, the last ends on it
    expect(g.tile * g.cols + g.gap * (g.cols - 1)).toBe(g.column + g.outset * 2);
    expect(g.outset).toBe(4);
  });
});

describe("what the open pane is about", () => {
  it("is the selection, else this folder, else the storage", () => {
    expect(paneAbout(["a", "b"], "f")).toEqual({ kind: "ids", ids: ["a", "b"] });
    expect(paneAbout([], "f")).toEqual({ kind: "ids", ids: ["f"] });
    expect(paneAbout([], undefined)).toEqual({ kind: "storage" });
  });
});
