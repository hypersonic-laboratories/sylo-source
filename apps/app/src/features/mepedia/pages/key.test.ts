// This device's key for a page's id (./key): made once and kept, a new one where the storage was cleared, and one for the session where
// the storage can't be read or written, so a page's route never changes under the person while the app is open.
import { beforeEach, expect, test, vi } from "vitest";

const store = vi.hoisted(() => ({ kept: new Map<string, string>(), fails: false }));
vi.mock("@/state/storage", () => ({
  kv: {
    getString: (key: string) => {
      if (store.fails) throw new Error("storage can't be read");
      return store.kept.get(key);
    },
    set: (key: string, value: string) => {
      if (store.fails) throw new Error("storage can't be written");
      store.kept.set(key, value);
    },
  },
}));
vi.mock("@/core/platform/random", () => {
  let ids = 0;
  return { newId: () => `random-${++ids}` };
});

beforeEach(() => {
  vi.resetModules();
  store.kept.clear();
  store.fails = false;
});

test("makes a key the first time, keeps it on the device, and reads it back after a reload", async () => {
  const { pageKey } = await import("./key");
  const made = pageKey();
  expect(made).toMatch(/^random-\d+random-\d+$/);
  expect([...store.kept.values()]).toEqual([made]);
  expect(pageKey()).toBe(made);
  vi.resetModules();
  expect((await import("./key")).pageKey()).toBe(made);
});

test("makes another once the storage is cleared: the routes made before lead to no page, and none is the name", async () => {
  const { pageKey } = await import("./key");
  const before = pageKey();
  store.kept.clear();
  vi.resetModules();
  const after = (await import("./key")).pageKey();
  expect(after).not.toBe(before);
  const { keyedPageIds } = await import("./derive");
  expect(keyedPageIds(after)("ana")).not.toBe(keyedPageIds(before)("ana"));
  expect(keyedPageIds(after)("ana")).toMatch(/^s-[0-9a-f]{16}$/);
});

test("where the storage can't be read or written, one key for the rest of the session, never a new one each time", async () => {
  store.fails = true;
  const { pageKey } = await import("./key");
  const first = pageKey();
  expect(first).toMatch(/^random-/);
  expect(pageKey()).toBe(first);
});
