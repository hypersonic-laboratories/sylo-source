import { describe, expect, it } from "vitest";

import { PLAY_COUNT_MS, PLAYS_FLUSH_MS, PLAYS_PER_FRAME, PlayCounter } from "./plays";

function harness(fail = false) {
  const frames: string[][] = [];
  const timers = { runs: [] as (() => void)[], cleared: 0 };
  const counter = new PlayCounter(
    async (ids) => {
      if (fail) {
        throw new Error("offline");
      }
      frames.push([...ids]);
    },
    {
      setInterval: (run, ms) => {
        expect(ms).toBe(PLAYS_FLUSH_MS);
        timers.runs.push(run);
        return timers.runs.length;
      },
      clearInterval: () => {
        timers.cleared += 1;
      },
    },
  );
  return { counter, frames, timers };
}

describe("counting plays", () => {
  it("counts a play after 30 s, once", () => {
    const { counter } = harness();
    counter.started("a", 200_000);
    counter.progressed(PLAY_COUNT_MS - 1);
    expect(counter.pendingCount()).toBe(0);
    counter.progressed(PLAY_COUNT_MS);
    counter.progressed(PLAY_COUNT_MS + 5000);
    expect(counter.pendingCount()).toBe(1);
  });

  it("counts a short song at half its length", () => {
    const { counter } = harness();
    counter.started("a", 20_000);
    counter.progressed(9_999);
    expect(counter.pendingCount()).toBe(0);
    counter.progressed(10_000);
    expect(counter.pendingCount()).toBe(1);
  });

  it("counts each play of a repeated song", () => {
    const { counter } = harness();
    for (let i = 0; i < 3; i += 1) {
      counter.started("a", 60_000);
      counter.progressed(31_000);
    }
    expect(counter.pendingCount()).toBe(3);
  });

  it("sends at most 50 ids a frame, a repeated song once a play, and stops its timer when none are left", async () => {
    const { counter, frames, timers } = harness();
    for (let i = 0; i < 120; i += 1) {
      counter.started("a", 60_000);
      counter.progressed(31_000);
    }
    expect(timers.runs).toHaveLength(1);
    await counter.flush();
    expect(frames.map((frame) => frame.length)).toEqual([PLAYS_PER_FRAME, PLAYS_PER_FRAME, 20]);
    expect(timers.cleared).toBe(1);
  });

  it("keeps the plays when a frame cannot be sent", async () => {
    const { counter } = harness(true);
    counter.started("a", 60_000);
    counter.progressed(31_000);
    await counter.flush();
    expect(counter.pendingCount()).toBe(1);
  });
});
