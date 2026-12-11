import { describe, expect, it } from "vitest";
import { rubberband, unrubberband } from "./rubberband";

const W = 340;

describe("unrubberband", () => {
  it.each([0, 1, 24, 120, 402, 600])("gives back the overshoot that stretched to what shows (%i pt)", (overshoot) => {
    expect(unrubberband(rubberband(overshoot, W), W)).toBeCloseTo(overshoot, 6);
    expect(unrubberband(rubberband(-overshoot, W), W)).toBeCloseTo(-overshoot, 6);
  });

  it("stays finite for a stretch the band never reaches (a spring's overshoot), picking up from half the view", () => {
    expect(unrubberband(W, W)).toBe(unrubberband(W / 2, W));
    expect(Number.isFinite(unrubberband(2 * W, W))).toBe(true);
  });
});
