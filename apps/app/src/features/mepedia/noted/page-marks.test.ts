// A page's listed facts say where they came from once: a letter for each source in the order the rows first name it, each row carrying its own.
import { describe, expect, it } from "vitest";

import { markLetter, sourceMarks } from "./page-marks";

describe("markLetter", () => {
  it("runs a to z, then aa, ab", () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(markLetter)).toEqual(["a", "b", "z", "aa", "ab", "az", "ba"]);
  });
});

describe("sourceMarks", () => {
  it("letters each source once, by the first row that names it, and counts the rows that rest on it", () => {
    const marks = sourceMarks([
      { id: "1", sources: [{ source: "paste" }] },
      { id: "2", sources: [{ source: "chat" }, { source: "paste" }] },
      { id: "3" },
      { id: "4", sources: [{ source: "paste" }] },
    ]);
    expect([...marks.byLine]).toEqual([
      ["1", "a"],
      ["2", "b"],
      ["4", "a"],
    ]);
    expect(marks.sources).toEqual([
      { source: "paste", letter: "a", count: 2 },
      { source: "chat", letter: "b", count: 1 },
    ]);
  });

  it("marks nothing for rows that name no source", () => {
    expect(sourceMarks([{ id: "1" }, { id: "2", sources: [] }])).toEqual({ byLine: new Map(), sources: [] });
  });
});
