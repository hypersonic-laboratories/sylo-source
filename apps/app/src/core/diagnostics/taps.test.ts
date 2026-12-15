// The hidden way in: ten taps, each within 700 ms of the last, open the developer screen; a slower tap starts the count again.
import { describe, expect, it } from "vitest";
import { NO_TAPS, TAP_GAP_MS, TAPS_TO_OPEN, type Taps, tapped } from "./taps.ts";

function tapAt(times: readonly number[]): boolean[] {
  let taps: Taps = NO_TAPS;
  return times.map((at) => {
    const next = tapped(taps, at);
    taps = next.taps;
    return next.opens;
  });
}

describe("tapped", () => {
  it("opens on the tenth quick tap, and not before", () => {
    const opens = tapAt(Array.from({ length: TAPS_TO_OPEN }, (_, index) => 1000 + index * 300));
    expect(opens.slice(0, -1).every((open) => !open)).toBe(true);
    expect(opens.at(-1)).toBe(true);
  });

  it("starts again after a tap that comes too late", () => {
    const quick = Array.from({ length: 9 }, (_, index) => index * 100);
    const late = 800 + TAP_GAP_MS + 1;
    const again = Array.from({ length: TAPS_TO_OPEN - 2 }, (_, index) => late + (index + 1) * 100);
    expect(tapAt([...quick, late, ...again]).some(Boolean)).toBe(false);
    expect(tapAt([...quick, 800 + TAP_GAP_MS])).toContain(true);
  });

  it("counts from nothing once the screen opened", () => {
    const opens = tapAt(Array.from({ length: TAPS_TO_OPEN * 2 }, (_, index) => index * 100));
    expect(opens.filter(Boolean)).toHaveLength(2);
    expect(opens[TAPS_TO_OPEN - 1]).toBe(true);
    expect(opens[TAPS_TO_OPEN * 2 - 1]).toBe(true);
  });
});

describe("a hidden entry with a count of its own", () => {
  it("opens after its own number of quick taps, and the developer screen's count stays ten", () => {
    let taps: Taps = NO_TAPS;
    const opened: boolean[] = [];
    for (let index = 0; index < 5; index += 1) {
      const next = tapped(taps, 1000 + index * 300, 5);
      taps = next.taps;
      opened.push(next.opens);
    }
    expect(opened).toEqual([false, false, false, false, true]);
    expect(TAPS_TO_OPEN).toBe(10);
  });
});
