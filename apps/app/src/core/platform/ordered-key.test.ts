// A key's writes in the order they were asked, with no write held up for good by one the store never answers, and no write that lands late
// undoing a later one.
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DeviceStore, memoryStore } from "./device-store.ts";
import { orderedKey, TURN_MS } from "./ordered-key.ts";

const KEY = "sylo.test-key";

afterEach(() => {
  vi.useRealTimers();
});

/** `store`, each of whose sets waits until the test lets it land, in any order. */
function heldStore() {
  const store = memoryStore();
  const held: { value: string; land: () => void }[] = [];
  const holding: DeviceStore = {
    ...store,
    set: (key, value) =>
      new Promise<void>((resolve) => {
        held.push({ value, land: () => void store.set(key, value).then(resolve) });
      }),
  };
  return { holding, store, held };
}

describe("a key written in order", () => {
  it("writes one at a time, in the order asked", async () => {
    const key = orderedKey(KEY);
    const store = memoryStore();
    await Promise.all([key.write(store, "a"), key.write(store, undefined), key.write(store, "b")]);
    expect(await store.get(KEY)).toBe("b");
  });

  it("puts back what was asked last when a held write lands while a newer one is still being written", async () => {
    vi.useFakeTimers();
    const key = orderedKey(KEY);
    const { holding, store, held } = heldStore();
    const a = key.write(holding, "a");
    await vi.advanceTimersByTimeAsync(TURN_MS);
    // a's turn ran out; b goes on, and is held too
    const b = key.write(holding, "b");
    await vi.advanceTimersByTimeAsync(0);
    expect(held.map((h) => h.value)).toEqual(["a", "b"]);
    // a sign-out comes once b's turn runs out as well
    const gone = key.write(store, undefined);
    await vi.advanceTimersByTimeAsync(TURN_MS);
    await gone;
    expect(await store.get(KEY)).toBeUndefined();
    // b lands, then a: each puts back the delete asked for after them
    held[1]?.land();
    await vi.advanceTimersByTimeAsync(0);
    held[0]?.land();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([a, b]);
    expect(await store.get(KEY)).toBeUndefined();
  });

  it("keeps two namespaces apart: a sign-in that lands late after its sign-out is gone again, whatever was asked of another since", async () => {
    vi.useFakeTimers();
    const key = orderedKey(KEY);
    const { holding, store: cloud, held } = heldStore();
    const server: DeviceStore = { ...memoryStore(), space: "staging@server" };
    const late = key.write(holding, "the cloud's");
    const gone = key.write(holding, undefined);
    await vi.advanceTimersByTimeAsync(TURN_MS);
    await gone;
    await key.write(server, "the server's");
    held[0]?.land();
    await late;
    expect(await cloud.get(KEY)).toBeUndefined();
    expect(await server.get(KEY)).toBe("the server's");
  });

  it("makes no namespace wait for another's held write", async () => {
    const key = orderedKey(KEY);
    void key.write(heldStore().holding, "never lands");
    const server: DeviceStore = { ...memoryStore(), space: "staging@server" };
    await key.write(server, "the server's");
    expect(await server.get(KEY)).toBe("the server's");
  });

  it("goes on after a write the store refused, and the refusal reaches its caller", async () => {
    const key = orderedKey(KEY);
    const store = memoryStore();
    const refusing: DeviceStore = { ...store, set: () => Promise.reject(new Error("refused")) };
    await expect(key.write(refusing, "a")).rejects.toThrow("refused");
    await key.write(store, "b");
    expect(await store.get(KEY)).toBe("b");
  });
});
