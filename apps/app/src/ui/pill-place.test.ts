import { describe, expect, it } from "vitest";

import { pillLeft } from "./pill-place";

const IDS = ["new", "pages", "facts", "sources", "globe"] as const;

describe("where the chosen pill starts", () => {
  it("is the track's padding past the cells before it", () => {
    const widths = { new: 63, pages: 63, facts: 63, sources: 63, globe: 95 };
    expect(pillLeft(IDS, widths, 4, 4)).toBe(256);
    expect(pillLeft(IDS, widths, 0, 4)).toBe(4);
  });

  it("follows the cells before it when they narrow and the chosen cell's own width does not change", () => {
    const wide = { new: 63, pages: 63, facts: 63, sources: 63, globe: 95 };
    const narrowed = { new: 59, pages: 59, facts: 59, sources: 59, globe: 95 };
    expect(pillLeft(IDS, narrowed, 4, 4)).toBe((pillLeft(IDS, wide, 4, 4) ?? 0) - 16);
  });

  it("waits until the chosen cell and every cell before it has been measured, and for a value that is no cell", () => {
    expect(pillLeft(IDS, { globe: 95 }, 4, 4)).toBeUndefined();
    expect(pillLeft(IDS, { new: 63, pages: 63, facts: 63, sources: 63 }, 4, 4)).toBeUndefined();
    expect(pillLeft(IDS, { new: 63 }, 0, 4)).toBe(4);
    expect(pillLeft(IDS, {}, -1, 4)).toBeUndefined();
  });
});
