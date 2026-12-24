import { describe, expect, test, vi } from "vitest";
import { PASS_EVERY_MS, spaced } from "./passes.ts";

/** A clock the test moves: a sleep ends when the time it names is reached. */
function harness(pass: () => Promise<void> = async () => undefined) {
  let now = 0;
  const sleeping: { readonly at: number; readonly wake: () => void }[] = [];
  const starts: number[] = [];
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const ask = spaced(
    () => {
      starts.push(now);
      return pass();
    },
    { now: () => now, sleep: (ms) => new Promise((resolve) => sleeping.push({ at: now + ms, wake: resolve })) },
  );
  return {
    ask,
    starts,
    settle,
    async to(at: number) {
      now = at;
      for (const each of sleeping.splice(0)) {
        each.at <= now ? each.wake() : sleeping.push(each);
      }
      await settle();
    },
  };
}

describe("when a pass starts", () => {
  test("the first ask, and one a minute after the last pass started, starts at once", async () => {
    const { ask, starts, to } = harness();
    await ask();
    await to(PASS_EVERY_MS);
    await ask();
    expect(starts).toEqual([0, PASS_EVERY_MS]);
  });

  test("a flood of pings makes one pass a minute, and the last ping is still answered by a pass that starts after it", async () => {
    const { ask, starts, to } = harness();
    await ask();
    const asked: Promise<void>[] = [];
    for (let at = 100; at < 3 * PASS_EVERY_MS; at += 100) {
      await to(at);
      asked.push(ask());
    }
    await to(3 * PASS_EVERY_MS);
    await Promise.all(asked);
    expect(starts).toEqual([0, 1, 2, 3].map((each) => each * PASS_EVERY_MS));
  });

  test("an ask while a pass goes is answered by the next one, never by the one that may have read `main` already", async () => {
    let end: () => void = () => undefined;
    const { ask, starts, to, settle } = harness(() => new Promise((resolve) => (end = resolve)));
    const first = ask();
    await settle();
    const second = ask();
    expect(ask()).toBe(second);
    await to(2 * PASS_EVERY_MS);
    expect(starts).toEqual([0]);
    end();
    await first;
    await settle();
    expect(starts).toEqual([0, 2 * PASS_EVERY_MS]);
    end();
    await second;
  });

  test("a pass that fails tells who asked for it and stops no later one", async () => {
    const { ask, starts, to } = harness(vi.fn(async () => undefined).mockRejectedValueOnce(new Error("no network")));
    await expect(ask()).rejects.toThrow("no network");
    await to(PASS_EVERY_MS);
    await ask();
    expect(starts).toEqual([0, PASS_EVERY_MS]);
  });
});
