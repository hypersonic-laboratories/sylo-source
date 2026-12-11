import { describe, expect, it } from "vitest";

import { DWELL_MS, dwellWait, ELAPSED_AFTER_MS, elapsedSeconds } from "./dwell.ts";

describe("step words stay long enough to read", () => {
  it("holds words for the dwell, then lets new ones in at once", () => {
    expect(dwellWait(1000, 1000)).toBe(DWELL_MS);
    expect(dwellWait(1000, 1300)).toBe(DWELL_MS - 300);
    expect(dwellWait(1000, 1000 + DWELL_MS)).toBe(0);
    expect(dwellWait(1000, 5000)).toBe(0);
  });

  it("dwells between 0.7 and 1 s, as the design asks", () => {
    expect(DWELL_MS).toBeGreaterThanOrEqual(700);
    expect(DWELL_MS).toBeLessThanOrEqual(1000);
  });
});

describe("a running step shows its seconds once it has taken a while", () => {
  it("shows nothing for a quick step, then whole seconds", () => {
    expect(elapsedSeconds(0, 1200)).toBeNull();
    expect(elapsedSeconds(0, ELAPSED_AFTER_MS - 1)).toBeNull();
    expect(elapsedSeconds(0, ELAPSED_AFTER_MS)).toBe(Math.floor(ELAPSED_AFTER_MS / 1000));
    expect(elapsedSeconds(10_000, 22_900)).toBe(12);
  });

  it("starts the clock between 5 and 10 s", () => {
    expect(ELAPSED_AFTER_MS).toBeGreaterThanOrEqual(5000);
    expect(ELAPSED_AFTER_MS).toBeLessThanOrEqual(10_000);
  });
});
