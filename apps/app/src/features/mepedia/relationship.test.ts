// What a relation says is a field the source states, never a word read out of a note, a role or a label.
import { describe, expect, it } from "vitest";

import { isRelation, RELATIONS, tieOf } from "./relationship";

describe("tieOf", () => {
  it("is the tie a stated relation makes between people", () => {
    for (const relation of ["partner", "child", "parent", "sibling", "family"] as const) expect(tieOf(relation)).toBe("family");
    expect(tieOf("lives-with")).toBe("lives-with");
    expect(tieOf("knows")).toBe("knows");
  });

  it("is none for no relation, or one about work", () => {
    expect(tieOf(undefined)).toBeUndefined();
    expect(tieOf("works-at")).toBeUndefined();
  });

  it("is the same whatever language the note was written in: there is no wording to read", () => {
    expect(isRelation("partner")).toBe(true);
    expect(RELATIONS.every(isRelation)).toBe(true);
    for (const words of ["wife", "아내", "esposa", "my wife's lawyer", "Sister", "friend"]) expect(isRelation(words)).toBe(false);
  });
});
