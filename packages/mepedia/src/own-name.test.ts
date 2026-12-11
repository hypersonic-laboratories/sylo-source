import { describe, expect, it } from "vitest";
import { isOwnName, withoutOwnNames } from "./own-name.ts";

describe("isOwnName", () => {
  it("is the name they go by, whole or by its first word, and any other name they gave, whole, in any case and in the possessive", () => {
    expect(isOwnName("Dan", "Dan")).toBe(true);
    expect(isOwnName("dan's", "Dan")).toBe(true);
    expect(isOwnName("Dan", "Dan Okafor")).toBe(true);
    expect(isOwnName("Daniel Okafor", "Dan", ["Daniel Okafor"])).toBe(true);
    expect(isOwnName("DANIEL OKAFOR'S", "Dan", ["Daniel Okafor"])).toBe(true);
  });

  it("is not a friend who shares a word with theirs, nor anything with no name held", () => {
    expect(isOwnName("Daniel", "Dan", ["Daniel Okafor"])).toBe(false);
    expect(isOwnName("Dan Smith", "Dan")).toBe(false);
    expect(isOwnName("Danny", "Dan")).toBe(false);
    expect(isOwnName("Dan", undefined)).toBe(false);
    expect(isOwnName("Dan", "", [""])).toBe(false);
  });
});

describe("withoutOwnNames", () => {
  it("leaves the subjects that are somebody else, in order, with their kinds", () => {
    const subjects = [
      { name: "Daniel Okafor", kind: "person" },
      { name: "Sara", kind: "person" },
      { name: "Lumen", kind: "org" },
    ];
    expect(withoutOwnNames(subjects, "Dan", ["Daniel Okafor"])).toEqual(subjects.slice(1));
    expect(withoutOwnNames(subjects, undefined)).toEqual(subjects);
  });
});
