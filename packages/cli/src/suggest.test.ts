import { describe, expect, test } from "vitest";
import { editDistance, listWords, suggest } from "./suggest.ts";

describe("editDistance", () => {
  test.for<[string, string, number]>([
    ["mail", "mail", 0],
    ["mial", "mail", 1],
    ["mai", "mail", 1],
    ["maill", "mail", 1],
    ["nail", "mail", 1],
    ["", "abc", 3],
    ["kitten", "sitting", 3],
  ])("%s to %s is %i", ([a, b, distance]) => {
    expect(editDistance(a, b)).toBe(distance);
  });
});

describe("suggest", () => {
  const names = ["mail", "map", "note", "notes", "web", "search", "send", "settings"];

  test("finds close names, closest first", () => {
    expect(suggest("mial", names)).toEqual(["mail"]);
    expect(suggest("sned", names)).toEqual(["send"]);
    expect(suggest("Note", names)).toEqual(["note", "notes"]);
  });

  test("offers names that start with the word", () => {
    expect(suggest("sett", names)).toEqual(["settings"]);
  });

  test("offers nothing far away", () => {
    expect(suggest("calendar", names)).toEqual([]);
    expect(suggest("", names)).toEqual([]);
    expect(suggest("x".repeat(1000), names)).toEqual([]);
  });

  test("offers at most three", () => {
    expect(suggest("ab", ["aa", "ac", "ad", "ae", "bb"])).toEqual(["aa", "ac", "ad"]);
  });
});

test("listWords", () => {
  expect(listWords([], "or")).toBe("");
  expect(listWords(["a"], "or")).toBe("a");
  expect(listWords(["a", "b"], "or")).toBe("a or b");
  expect(listWords(["a", "b", "c"], "and")).toBe("a, b and c");
});
