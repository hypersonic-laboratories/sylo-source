import { describe, expect, test } from "vitest";

import { FUSE, fuseOffset } from "./fuse-ring";

describe("the fuse", () => {
  test("is whole at the start, gone at the end, and burns down at the clock's pace between", () => {
    const around = fuseOffset(0);
    expect(fuseOffset(1)).toBe(0);
    expect(around).toBeCloseTo(Math.PI * (FUSE - 1.75), 5);
    expect(fuseOffset(0.5)).toBeCloseTo(around / 2, 5);
    // outside 0 to 1 it holds at its ends
    expect(fuseOffset(1.4)).toBe(0);
    expect(fuseOffset(-0.2)).toBeCloseTo(around, 5);
  });
});
