import { describe, expect, it } from "vitest";
import { SeenCalls, type SeenStorage } from "../src/seen.ts";

const memory = (): SeenStorage & { held: Record<string, unknown> } => {
  const held: Record<string, unknown> = {};
  return {
    held,
    get: async (keys) => Object.fromEntries(keys.filter((key) => key in held).map((key) => [key, held[key]])),
    set: async (items) => {
      Object.assign(held, items);
    },
  };
};

describe("calls begun before", () => {
  it("says a call is new once, and not new after, even to a worker that starts again over the same storage", async () => {
    const storage = memory();
    expect(await new SeenCalls(storage).begin("c1")).toBe(true);
    expect(await new SeenCalls(storage).begin("c1")).toBe(false);
    expect(await new SeenCalls(storage).begin("c2")).toBe(true);
  });

  it("keeps ids and when they began, for the ten minutes an answer is kept, and not by count", async () => {
    const storage = memory();
    const clock = { now: 1_000_000 };
    const seen = new SeenCalls(storage, () => clock.now);
    for (let each = 0; each < 1000; each += 1) {
      await seen.begin(`c${each}`);
    }
    // a long task's first call is still known after a thousand more, which the cap of 256 forgot
    expect(await seen.begin("c0")).toBe(false);
    expect(await seen.begin("c999")).toBe(false);
    expect(JSON.stringify(storage.held.calls)).not.toContain("click");
    clock.now += 10 * 60_000 - 1;
    expect(await seen.begin("c0")).toBe(false);
    clock.now += 2;
    // the session's ten minutes are over: the ids go with it
    expect(await seen.begin("c0")).toBe(true);
    expect((storage.held.calls as unknown[]).length).toBe(1);
  });

  it("takes the shape an earlier worker kept (ids alone) as begun just now", async () => {
    const storage = memory();
    storage.held.calls = ["old1", "old2"];
    const seen = new SeenCalls(storage, () => 5);
    expect(await seen.begin("old1")).toBe(false);
    expect(await seen.begin("new")).toBe(true);
  });

  it("serialises two calls begun together", async () => {
    const seen = new SeenCalls(memory());
    expect(await Promise.all([seen.begin("x"), seen.begin("x")])).toEqual([true, false]);
  });
});
