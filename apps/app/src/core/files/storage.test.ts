// The storage the plan and the Library's bar draw: nothing until `usage` was read, then the bytes in use and the limit as your Sylo said them; a reading that
// cannot be had leaves the last one; reads that overlap share one.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { refreshStorage, useStorage } from "./storage.ts";

beforeEach(() => useStorage.getState().clear());

describe("readings that miss", () => {
  it("count in a row, and a reading that answers starts the count again", async () => {
    await refreshStorage(async () => undefined);
    await refreshStorage(async () => undefined);
    expect(useStorage.getState().misses).toBe(2);
    await refreshStorage(async () => ({ used: 1, limit: 2 }));
    expect(useStorage.getState().misses).toBe(0);
  });
});

describe("the storage in use", () => {
  it("is unknown before a reading, and is your Sylo's numbers after", async () => {
    expect(useStorage.getState().usage).toBeUndefined();
    await refreshStorage(async () => ({ used: 1_234_000_000, limit: 5_000_000_000 }));
    expect(useStorage.getState().usage).toEqual({ used: 1_234_000_000, limit: 5_000_000_000 });
  });

  it("keeps the last reading when the next cannot be had", async () => {
    await refreshStorage(async () => ({ used: 10, limit: 100 }));
    await refreshStorage(async () => undefined);
    expect(useStorage.getState().usage).toEqual({ used: 10, limit: 100 });
    await refreshStorage(async () => ({ used: 20, limit: 100 }));
    expect(useStorage.getState().usage?.used).toBe(20);
  });

  it("asks once for reads that overlap, as a burst of file events does", async () => {
    const read = vi.fn(async () => ({ used: 5, limit: 50 }));
    await Promise.all([refreshStorage(read), refreshStorage(read), refreshStorage(read)]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("drops a reading that was on its way when the storage was cleared: it was the last person's", async () => {
    let answer: (usage: { used: number; limit: number }) => void = () => undefined;
    const slow = refreshStorage(() => new Promise((resolve) => (answer = resolve)));
    useStorage.getState().clear();
    answer({ used: 99, limit: 100 });
    await slow;
    expect(useStorage.getState().usage).toBeUndefined();
    // the next person's read is not held back by the one that was dropped
    await refreshStorage(async () => ({ used: 1, limit: 2 }));
    expect(useStorage.getState().usage).toEqual({ used: 1, limit: 2 });
  });
});
