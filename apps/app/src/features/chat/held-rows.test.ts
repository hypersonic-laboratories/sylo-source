import { afterEach, describe, expect, it } from "vitest";
import * as heldRows from "./held-rows";
import { forgetRowSizes, heldCount, knownRowSize, noteRowSize, rowKey } from "./held-rows";

const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}` }));
const none = () => false;
const all = () => true;

afterEach(() => forgetRowSizes());

describe("a page read from further back", () => {
  it("is held above the row shown first until it and that row under it are measured", () => {
    const now = [...rows(0, 20), ...rows(20, 60)];
    expect(heldCount(now, "r20", none)).toBe(20);
    expect(heldCount(now, "r20", all)).toBe(0);
    // the row that was first counts too: it draws anew under the page
    expect(heldCount(now, "r20", (key) => key !== "r20")).toBe(20);
  });

  it("holds nothing when nothing was shown, nothing came above, or the row shown first is gone", () => {
    expect(heldCount(rows(0, 80), undefined, none)).toBe(0);
    expect(heldCount(rows(0, 80), "r0", none)).toBe(0);
    expect(heldCount(rows(100, 35), "r0", none)).toBe(0);
  });

  it("gives the list a measured row's height, the first row's apart, and forgets them at another width", () => {
    noteRowSize(rowKey({ id: "r3" }, 0), 140, 358);
    noteRowSize(rowKey({ id: "r3" }, 5), 106, 358);
    expect(knownRowSize({ id: "r3" }, 0)).toBe(140);
    expect(knownRowSize({ id: "r3" }, 5)).toBe(106);
    expect(knownRowSize({ id: "r4" }, 6)).toBeUndefined();
    noteRowSize("r9", 80, 720);
    expect(knownRowSize({ id: "r3" }, 5)).toBeUndefined();
    expect(knownRowSize({ id: "r9" }, 2)).toBe(80);
  });

  it("keys the first row apart from the same row under another", () => {
    expect(rowKey({ id: "r1" }, 0)).not.toBe(rowKey({ id: "r1" }, 1));
    expect(rowKey({ id: "r1" }, 7)).toBe("r1");
  });
});

describe("heights measured ahead after a relayout", () => {
  it("are not served until the row is measured again: the list asks for a fixed height once more when it measures its rows again, and gets none", () => {
    noteRowSize(rowKey({ id: "r3" }, 5), 106, 358);
    expect(knownRowSize({ id: "r3" }, 5)).toBe(106);
    // the text size changed: Transcript's hook forgets them just before Legend List clears its caches
    forgetRowSizes();
    expect(knownRowSize({ id: "r3" }, 5)).toBeUndefined();
    // the same width as before the change: the row measured at the new size is served, the old one never is
    noteRowSize(rowKey({ id: "r3" }, 5), 190, 358);
    expect(knownRowSize({ id: "r3" }, 5)).toBe(190);
  });

  it("do not depend on a layout key read while rendering", () => {
    expect(Object.keys(heldRows)).not.toContain("rowSizesAt");
  });
});
