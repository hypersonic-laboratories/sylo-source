import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KEY_GAP_MAX_MS,
  KEY_GAP_MIN_MS,
  KEY_HOLD_MAX_MS,
  KEY_HOLD_MIN_MS,
  keyGap,
  keyHold,
  type Pace,
  Pacing,
  TYPE_PAUSE_MAX_MS,
  waitFor,
} from "./typing-pace.ts";

/** A seeded generator (mulberry32), so a failing run can be run again. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (values: number[]): number => values.reduce((all, each) => all + each, 0) / values.length;
const deviation = (values: number[]): number => {
  const middle = mean(values);
  return Math.sqrt(mean(values.map((each) => (each - middle) ** 2)));
};

describe("the pauses of a person's typing", () => {
  it("keep the gap between a key and the next within 40 and 140 ms, and the hold within 30 and 110, whatever the random numbers are", () => {
    for (const random of [seeded(1), seeded(2), Math.random, () => 0, () => 0.999999999, () => 0.5]) {
      for (let at = 0; at < 5000; at++) {
        const gap = keyGap(random);
        const hold = keyHold(random);
        expect(gap).toBeGreaterThanOrEqual(KEY_GAP_MIN_MS);
        expect(gap).toBeLessThanOrEqual(KEY_GAP_MAX_MS);
        expect(hold).toBeGreaterThanOrEqual(KEY_HOLD_MIN_MS);
        expect(hold).toBeLessThanOrEqual(KEY_HOLD_MAX_MS);
      }
    }
  });

  it("are not constant: they spread, lean to the short side with a longer tail, and don't heap up at the ends", () => {
    const random = seeded(7);
    const gaps = Array.from({ length: 20_000 }, () => keyGap(random));
    expect(new Set(gaps.map((each) => Math.round(each))).size).toBeGreaterThan(60);
    expect(deviation(gaps)).toBeGreaterThan(12);
    expect(deviation(gaps)).toBeLessThan(40);
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted[sorted.length / 2] as number;
    expect(median).toBeGreaterThan(60);
    expect(median).toBeLessThan(80);
    expect(mean(gaps)).toBeGreaterThan(median);
    expect(gaps.filter((each) => each === KEY_GAP_MIN_MS || each === KEY_GAP_MAX_MS)).toHaveLength(0);
    const holds = Array.from({ length: 20_000 }, () => keyHold(random));
    expect(deviation(holds)).toBeGreaterThan(8);
    expect(mean(holds)).toBeGreaterThan(45);
    expect(mean(holds)).toBeLessThan(75);
  });

  it("don't repeat from one key to the next", () => {
    const random = seeded(11);
    const gaps = Array.from({ length: 200 }, () => keyGap(random));
    expect(gaps.filter((each, index) => index > 0 && each === gaps[index - 1])).toHaveLength(0);
  });
});

describe("waiting", () => {
  // Virtual time: the wait is checked against a clock the test advances itself, so a loaded runner cannot make it late or early.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes the time asked, and ends early and quietly when the call is cancelled", async () => {
    let done = false;
    void waitFor(60, new AbortController().signal).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(59);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);

    const abort = new AbortController();
    let released = false;
    void waitFor(5000, abort.signal).then(() => {
      released = true;
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(released).toBe(false);
    abort.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toBe(true);
    // the pause was let go, not left to run out: its timer is gone
    expect(vi.getTimerCount()).toBe(0);

    // an already cancelled call does not wait at all
    let skipped = false;
    void waitFor(5000, abort.signal).then(() => {
      skipped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(skipped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** A pace of fixed pauses that records what it is asked to wait. */
function fixed(gap: number, hold: number): Pace & { readonly asked: number[] } {
  const asked: number[] = [];
  return {
    asked,
    gap: () => gap,
    hold: () => hold,
    async wait(ms) {
      asked.push(ms);
    },
  };
}

describe("a call's pauses", () => {
  // The clock held still, so the budget a call is given is the same however long the runner takes to get through the test.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are waited as the pace gives them when there's time", async () => {
    const pace = fixed(80, 60);
    const pacing = new Pacing(pace, new AbortController().signal, Date.now() + 60_000, 6);
    await pacing.gap();
    await pacing.hold();
    await pacing.gap();
    expect(pace.asked).toEqual([80, 60, 80]);
  });

  it("stay under the most a text takes together, however many there are", async () => {
    const pace = fixed(140, 110);
    const pacing = new Pacing(pace, new AbortController().signal, Date.now() + 600_000, 80);
    for (let at = 0; at < 80; at++) {
      await (at % 2 === 0 ? pacing.gap() : pacing.hold());
    }
    expect(pace.asked.reduce((all, each) => all + each, 0)).toBeLessThanOrEqual(TYPE_PAUSE_MAX_MS);
  });

  it("are shortened to leave the call its budget, and are none when it has none to spare", async () => {
    const pace = fixed(100, 80);
    const pacing = new Pacing(pace, new AbortController().signal, Date.now() + 3600, 20);
    for (let at = 0; at < 20; at++) {
      await (at % 2 === 0 ? pacing.gap() : pacing.hold());
    }
    expect(pace.asked.reduce((all, each) => all + each, 0)).toBeLessThan(620);
    expect(pace.asked.slice(-4).every((each) => each > 0)).toBe(true);
    const none = fixed(100, 80);
    await new Pacing(none, new AbortController().signal, Date.now() + 2000, 4).gap();
    expect(none.asked).toEqual([0]);
  });
});
