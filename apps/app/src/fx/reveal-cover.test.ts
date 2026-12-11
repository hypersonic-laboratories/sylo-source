import { describe, expect, test } from "vitest";
import { coverStep, sameEnd } from "./reveal-cover";

const END = { x: 120, y: 24, height: 22 };

describe("a streaming block's reveal cover", () => {
  test("goes once the block is no longer written, even when its end was never measured", () => {
    // a block that mounted covered whole and was never measured: before, two unmeasured ends were "the same" and the whole cover stayed
    expect(coverStep(false, null, null)).toEqual({ set: true, to: null });
    expect(coverStep(false, null, END)).toEqual({ set: true, to: null });
  });

  test("follows the measured end while the block is written, and is left alone when the end hasn't moved", () => {
    expect(coverStep(true, END, null)).toEqual({ set: true, to: END });
    expect(coverStep(true, { ...END, x: 140 }, END)).toEqual({ set: true, to: { ...END, x: 140 } });
    expect(coverStep(true, END, { ...END })).toEqual({ set: false });
    // still written and still unmeasured: the cover a block mounts with stays until its end is known
    expect(coverStep(true, null, null)).toEqual({ set: false });
    expect(coverStep(true, null, END)).toEqual({ set: true, to: null });
  });

  test("treats ends within a hundredth of a point as the same place", () => {
    expect(sameEnd(END, { ...END, x: 120.005 })).toBe(true);
    expect(sameEnd(END, { ...END, y: 24.5 })).toBe(false);
    expect(sameEnd(null, null)).toBe(true);
    expect(sameEnd(END, null)).toBe(false);
  });
});
