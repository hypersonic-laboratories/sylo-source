// The reader that asks again until a read answers: backoff, holds, giving up when nobody waits, a poke while a read is on its way.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createReader, GIVE_UP_MS, READ_DELAYS } from "./reader";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig(answers: boolean[]) {
  const asked: number[] = [];
  const read = async () => {
    asked.push(Date.now());
    return answers.shift() ?? true;
  };
  const reader = createReader({
    read,
    after: (ms, run) => {
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    },
    now: () => Date.now(),
  });
  return { reader, asked };
}

describe("reading until a read answers", () => {
  it("reads at once and stops at the first answer", async () => {
    const { reader, asked } = rig([true]);
    reader.poke();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(1);
  });

  it("asks again after a growing wait, then every five seconds, for as long as a screen holds it", async () => {
    const { reader, asked } = rig([false, false, false, false, false, false, true]);
    const release = reader.hold();
    await vi.advanceTimersByTimeAsync(0);
    const start = asked[0] ?? 0;
    await vi.advanceTimersByTimeAsync(60_000);
    // 0, +1, +2, +3, +5, +5, +5 seconds
    expect(asked.map((t) => (t - start) / 1000)).toEqual([0, 1, 3, 6, 11, 16, 21]);
    release();
  });

  it("does not stop after five misses as the old retry did", async () => {
    const { reader, asked } = rig(Array.from({ length: 40 }, () => false));
    reader.hold();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(asked.length).toBeGreaterThan(40);
  });

  it("gives up after a couple of minutes when no screen holds it", async () => {
    const { reader, asked } = rig(Array.from({ length: 100 }, () => false));
    reader.poke();
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 60_000);
    const count = asked.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(asked.length).toBe(count);
    expect(count).toBeGreaterThan(READ_DELAYS.length);
  });

  it("keeps going when a screen takes it up after the prefetch gave up", async () => {
    const { reader, asked } = rig(Array.from({ length: 100 }, () => false));
    reader.poke();
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 30_000);
    const count = asked.length;
    const release = reader.hold();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked.length).toBeGreaterThan(count + 3);
    release();
  });

  it("reads again after a poke while a read is on its way, whatever that read found", async () => {
    let finish: (ok: boolean) => void = () => undefined;
    let n = 0;
    const reader = createReader({
      read: () => {
        n += 1;
        return n === 1 ? new Promise<boolean>((resolve) => (finish = resolve)) : Promise.resolve(true);
      },
      after: (ms, run) => {
        const t = setTimeout(run, ms);
        return () => clearTimeout(t);
      },
      now: () => Date.now(),
    });
    reader.poke();
    reader.poke();
    expect(n).toBe(1);
    finish(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(2);
  });

  it("treats a read that throws as one that found nothing", async () => {
    let n = 0;
    const reader = createReader({
      read: async () => {
        n += 1;
        if (n === 1) throw new Error("socket closed");
        return true;
      },
      after: (ms, run) => {
        const t = setTimeout(run, ms);
        return () => clearTimeout(t);
      },
      now: () => Date.now(),
    });
    reader.poke();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(n).toBe(2);
  });

  it("stop() lets go of the wait to come", async () => {
    const { reader, asked } = rig([false, false, true]);
    reader.poke();
    await vi.advanceTimersByTimeAsync(0);
    reader.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked).toHaveLength(1);
  });
});
