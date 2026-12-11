import { describe, expect, it } from "vitest";

import {
  BAR_MS,
  BAR_PITCH,
  barCount,
  barsOf,
  clipBarCount,
  clipBars,
  elapsedLabel,
  fitHistory,
  levelFromDb,
  PEAK_WINDOW,
  pushLevel,
  REST,
  scrolled,
  smooth,
} from "./level";

describe("levelFromDb", () => {
  it("maps dBFS onto the window, silence and gaps to 0", () => {
    expect(levelFromDb(-160)).toBe(0);
    expect(levelFromDb(undefined)).toBe(0);
    expect(levelFromDb(null)).toBe(0);
    expect(levelFromDb(Number.NaN)).toBe(0);
    expect(levelFromDb(-48)).toBe(0);
    expect(levelFromDb(-10)).toBe(1);
    expect(levelFromDb(0)).toBe(1);
    expect(levelFromDb(-29)).toBeCloseTo(0.5, 5);
    expect(levelFromDb(-21, PEAK_WINDOW)).toBeCloseTo(0.5, 5);
  });
});

describe("smooth", () => {
  it("goes up fast, down slowly, and never below a dot", () => {
    expect(smooth(0.1, 1)).toBeCloseTo(0.928, 3);
    expect(smooth(1, 0)).toBeCloseTo(0.712, 3);
    expect(smooth(0.1, Number.NaN)).toBe(REST);
  });
});

describe("barCount", () => {
  it("fits the width at the pitch, within bounds", () => {
    expect(barCount(0)).toBe(30);
    expect(barCount(240)).toBe(Math.floor((240 + BAR_PITCH - 3) / BAR_PITCH));
    expect(barCount(20)).toBe(12);
    expect(barCount(5000)).toBe(200);
  });
});

describe("elapsedLabel", () => {
  it("is m:ss", () => {
    expect(elapsedLabel(0)).toBe("0:00");
    expect(elapsedLabel(999)).toBe("0:00");
    expect(elapsedLabel(65_400)).toBe("1:05");
    expect(elapsedLabel(300_000)).toBe("5:00");
    expect(elapsedLabel(-5)).toBe("0:00");
  });
});

describe("pushLevel", () => {
  it("scrolls: the newest reading ends the history and the oldest leaves", () => {
    const history = pushLevel([REST, REST, REST], 3, 1);
    expect(history).toHaveLength(3);
    expect(history[2]).toBeGreaterThan(0.9);
    expect(pushLevel(history, 3, 0)[0]).toBe(history[1]);
  });
  it("pads a short history with dots at the left", () => {
    expect(pushLevel([], 4, 0)).toEqual([REST, REST, REST, REST]);
  });
});

describe("clipBars", () => {
  it("draws the same bars for the same clip, different ones for another, all within range", () => {
    const a = clipBars("clip-1", 30);
    expect(clipBars("clip-1", 30)).toEqual(a);
    expect(clipBars("clip-2", 30)).not.toEqual(a);
    expect(a).toHaveLength(30);
    for (const bar of a) {
      expect(bar).toBeGreaterThanOrEqual(0.15);
      expect(bar).toBeLessThanOrEqual(1);
    }
  });
  it("draws more bars for a longer clip, within bounds", () => {
    expect(clipBarCount(1000)).toBe(18);
    expect(clipBarCount(12_000)).toBe(30);
    expect(clipBarCount(300_000)).toBe(40);
  });
});

// A shared value freezes the array it is given in a debug build, so the strip may never write to what it handed over.
describe("the strip's history under a shared value that freezes what it holds", () => {
  it("keeps scrolling after every array it handed over was frozen", () => {
    const shared = { value: [] as number[] };
    const set = (next: number[]) => {
      shared.value = Object.freeze(next) as number[];
    };
    let values = fitHistory(
      Array.from({ length: 5 }, () => REST),
      8,
    );
    set(values);
    for (let step = 1; step <= 50; step += 1) {
      values = scrolled(values, step / 100);
      set(values);
    }
    expect(shared.value).toHaveLength(8);
    expect(shared.value.at(-1)).toBe(0.5);
    expect(shared.value[0]).toBe(0.43);
  });

  it("fits a frozen history to a new count without writing to it", () => {
    const frozen = Object.freeze([0.2, 0.3, 0.4]);
    expect(fitHistory(frozen, 5)).toEqual([REST, REST, 0.2, 0.3, 0.4]);
    expect(fitHistory(frozen, 2)).toEqual([0.3, 0.4]);
    expect(scrolled(frozen, 0.9)).toEqual([0.3, 0.4, 0.9]);
    expect(frozen).toEqual([0.2, 0.3, 0.4]);
  });
});

describe("the strip's pace", () => {
  it("is one bar per 100 ms, which at the pitch is 55 pt of scroll a second", () => {
    expect(BAR_MS).toBe(100);
    expect((1000 / BAR_MS) * BAR_PITCH).toBe(55);
  });
});

describe("barsOf", () => {
  it("draws dots for a take with no bars and nothing for no room", () => {
    expect(barsOf([], 3)).toEqual([REST, REST, REST]);
    expect(barsOf([0.5], 0)).toEqual([]);
  });

  it("takes the loudest of each bar's share and scales the take's loudest to full height", () => {
    const bars = barsOf([0.1, 0.4, 0.2, 0.8], 2);
    expect(bars).toEqual([0.4 / 0.8, 1]);
  });

  it("shows a quiet take's shape without pretending it is loud", () => {
    const bars = barsOf([0.05, 0.2], 2);
    expect(bars[1]).toBeCloseTo(0.2 / 0.35);
    expect(Math.max(...bars)).toBeLessThan(1);
  });

  it("repeats a short take across more bars and never drops below a dot", () => {
    const bars = barsOf([0, 1], 4);
    expect(bars).toHaveLength(4);
    expect(Math.min(...bars)).toBe(REST);
  });
});
