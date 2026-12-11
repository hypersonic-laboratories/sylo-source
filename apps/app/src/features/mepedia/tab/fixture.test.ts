import { describe, expect, it } from "vitest";

import { demoFixture, scaleFixture } from "./fixture";

describe("fixture states", () => {
  it("the demo has a few dozen facts waiting for tonight, pages with new facts, and a few kept off pages", () => {
    const fx = demoFixture();
    const by = (s: string) => fx.facts.filter((f) => f.state === s).length;
    expect(by("waiting")).toBeGreaterThan(15);
    expect(by("waiting")).toBeLessThan(80);
    expect(by("kept")).toBeGreaterThan(5);
    expect(fx.unwritten.size).toBeGreaterThan(0);
  });
  it("the scale fixture is 5,000 facts on 1,500 pages", () => {
    const fx = scaleFixture();
    expect(Math.abs(fx.facts.length - 5000)).toBeLessThan(120);
    expect(fx.pages).toHaveLength(1500);
  });
  it("names are natural: no page ends in a number", () => {
    for (const fx of [demoFixture(), scaleFixture()]) expect(fx.pages.filter((p) => /\d$/.test(p.name))).toEqual([]);
  });
});
