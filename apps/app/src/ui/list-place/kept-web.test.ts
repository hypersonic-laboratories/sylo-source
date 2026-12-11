import { describe, expect, it } from "vitest";
import { webOffset, webPlace } from "./kept-web";

const rows = ["a", "b", "c", "d"];
const list = (scroll: number) => ({
  getState: () => ({
    scroll,
    start: scroll >= 200 ? 2 : 0,
    data: rows,
    positionAtIndex: (i: number) => i * 100,
    positionByKey: (k: string) => (rows.includes(k) ? rows.indexOf(k) * 100 : undefined),
  }),
});

describe("a web list's kept place", () => {
  it("is the row at the top and the px into it", () => {
    expect(webPlace(list(250), (item) => String(item))).toEqual({ kind: "row", key: "c", into: 50 });
  });
  it("is put back at that row's position, wherever rows have moved to", () => {
    expect(webOffset(list(0), { kind: "row", key: "c", into: 50 })).toBe(250);
  });
  it("falls back to nothing when the row is gone", () => {
    expect(webOffset(list(0), { kind: "row", key: "gone", into: 5 })).toBeNull();
  });
});
