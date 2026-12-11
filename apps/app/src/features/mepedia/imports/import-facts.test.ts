// The facts list of an import: the kinds to narrow to, the narrowing, and a page of rows at a time.
import { describe, expect, it } from "vitest";

import { KIND_WORD } from "../words";
import { emptyWords, kindsOf, more, narrow } from "./import-facts";
import { ROWS } from "./live-view";

const rows = [
  { id: "1", kind: "person" as const },
  { id: "2", kind: "pet" as const },
  { id: "3", kind: "place" as const },
  { id: "4", kind: "private" as const },
  { id: "5", kind: "event" as const },
  { id: "6", kind: "project" as const },
  { id: "7", kind: undefined },
];

describe("kindsOf", () => {
  it("counts the facts by the kind of page they sit on, as the breakdown does, the most first, with the private ones apart; a fact no page holds yet is of none", () => {
    expect(kindsOf([...rows, { id: "8", kind: "person" as const }])).toEqual([
      { id: "person", label: "Person", n: 2 },
      { id: "event", label: "Event", n: 1 },
      { id: "pet", label: "Pet", n: 1 },
      { id: "place", label: "Place", n: 1 },
      { id: "private", label: "Private", n: 1 },
      { id: "project", label: "Project", n: 1 },
    ]);
  });
  it("says the breakdown's own words and counts: the chips and the bar are one vocabulary", () => {
    const facts = [...Array(97)].map((_, i) => ({ id: `p${i}`, kind: "person" as const }));
    expect(kindsOf(facts)).toEqual([{ id: "person", label: KIND_WORD.person, n: 97 }]);
  });
  it("is nothing for no facts", () => expect(kindsOf([])).toEqual([]));
});

describe("narrow", () => {
  it("keeps one kind's facts, or all of them for none", () => {
    expect(narrow(rows, "person").map((row) => row.id)).toEqual(["1"]);
    expect(narrow(rows, "private").map((row) => row.id)).toEqual(["4"]);
    expect(narrow(rows, null)).toHaveLength(rows.length);
    expect(narrow(rows, "work")).toEqual([]);
  });
});

describe("more", () => {
  it("adds a page, or what is left, or nothing", () => {
    expect(more(ROWS, 5_000)).toBe(ROWS);
    expect(more(ROWS, ROWS + 7)).toBe(7);
    expect(more(ROWS, ROWS)).toBe(0);
    expect(more(ROWS, 3)).toBe(0);
  });
});

describe("emptyWords", () => {
  it("never says nothing was kept before the import has ended (while it is sending or reading, rows are still to come)", () => {
    expect(emptyWords("facts", false)).toBe("Facts show up here as they are read.");
    expect(emptyWords("pages", false)).toBe("Pages show up here as their facts are read.");
    expect(emptyWords("facts", false)).not.toMatch(/kept/);
  });
  it("says what the server said of the import once it has ended, and nothing where it said nothing", () => {
    expect(emptyWords("facts", true, { line: "Nothing new. It was all there already." })).toBe("Nothing new. It was all there already.");
    expect(emptyWords("pages", true, { line: "None of its facts are kept now." })).toBe("None of its facts are kept now.");
    expect(emptyWords("facts", true, {})).toBeUndefined();
    expect(emptyWords("facts", true)).toBeUndefined();
  });
  it("keeps the wait words while it is not ended, whatever the status says", () => {
    expect(emptyWords("facts", false, { line: "Nothing new." })).toBe("Facts show up here as they are read.");
  });
});
