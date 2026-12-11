import { describe, expect, it } from "vitest";

import { DIM_FLOOR, dimOf } from "./weight";

describe("dimOf", () => {
  it("leaves a page with no importance whole", () => {
    expect(dimOf(undefined)).toBe(1);
    expect(dimOf(Number.NaN)).toBe(1);
  });
  it("leaves the middle and above whole", () => {
    expect(dimOf(50)).toBe(1);
    expect(dimOf(100)).toBe(1);
  });
  it("fades below the middle to a floor, never to nothing", () => {
    expect(dimOf(0)).toBe(DIM_FLOOR);
    expect(dimOf(-10)).toBe(DIM_FLOOR);
    expect(dimOf(25)).toBeGreaterThan(DIM_FLOOR);
    expect(dimOf(25)).toBeLessThan(1);
    expect(dimOf(10)).toBeLessThan(dimOf(40));
  });
});
