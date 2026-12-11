import { describe, expect, it, vi } from "vitest";

import { isNearEnd, onNearEnd, reportNearEnd } from "./nearEnd.ts";

describe("isNearEnd", () => {
  it("is near when the end is within a screen", () => {
    expect(isNearEnd(1000, 800, 2400)).toBe(true);
    expect(isNearEnd(0, 800, 2400)).toBe(false);
    expect(isNearEnd(0, 800, 1500)).toBe(true);
  });
  it("is never near before the viewport is measured", () => {
    expect(isNearEnd(0, 0, 0)).toBe(false);
  });
});

describe("onNearEnd", () => {
  it("calls the listeners until they stop", () => {
    const fn = vi.fn();
    const stop = onNearEnd(fn);
    reportNearEnd();
    stop();
    reportNearEnd();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
