import { describe, expect, it } from "vitest";
import { groupOf } from "../groups";
import { demoFixture } from "../tab/fixture";
import { YOU } from "../types";
import { fullGraphPages } from "./full-view";

const pages = demoFixture().pages;

describe("the full-screen graph's filter", () => {
  it("draws every page for none picked, the count the tab gives", () => {
    expect(fullGraphPages(pages, null, groupOf, YOU)).toHaveLength(58);
  });
  it("draws one group and always you", () => {
    const people = fullGraphPages(pages, "people", groupOf, YOU);
    expect(people.some((p) => p.id === YOU)).toBe(true);
    expect(people.filter((p) => p.id !== YOU).every((p) => groupOf(p) === "people")).toBe(true);
    expect(people.length).toBeLessThan(pages.length);
  });
  it("a group with no pages leaves you alone", () => {
    expect(
      fullGraphPages(
        pages.filter((p) => p.kind === "person"),
        "places",
        groupOf,
        YOU,
      ).map((p) => p.id),
    ).toEqual([YOU]);
  });
});
