import { describe, expect, it } from "vitest";

import { arrive, type Held, settled, swept } from "./handover";

const one: Held<string>[] = [{ id: 1, look: "fox", leaving: false }];

describe("swapping the creature in Customize", () => {
  it("puts the new creature under the one on screen", () => {
    const held = arrive(one, 2, "bunny");
    expect(held.map((h) => h.look)).toEqual(["bunny", "fox"]);
    expect(held.every((h) => !h.leaving)).toBe(true);
  });

  it("keeps the old creature until the new one is on screen, then lets it go", () => {
    const held = arrive(one, 2, "bunny");
    const done = settled(held, 2);
    expect(done.map((h) => [h.look, h.leaving])).toEqual([
      ["bunny", false],
      ["fox", true],
    ]);
    expect(swept(done).map((h) => h.look)).toEqual(["bunny"]);
  });

  it("drops the ones a quicker switch skipped when a later one is on screen", () => {
    const held = arrive(arrive(one, 2, "bunny"), 3, "bear");
    expect(swept(settled(held, 3)).map((h) => h.look)).toEqual(["bear"]);
  });

  it("lets the old one go when the middle one is on screen first, and keeps waiting for the newest", () => {
    const held = arrive(arrive(one, 2, "bunny"), 3, "bear");
    expect(swept(settled(held, 2)).map((h) => h.look)).toEqual(["bear", "bunny"]);
  });

  it("changes nothing when the creature on screen has nothing above it, or is gone", () => {
    expect(settled(one, 1)).toBe(one);
    expect(settled(one, 9)).toBe(one);
    expect(swept(one)).toBe(one);
  });
});
