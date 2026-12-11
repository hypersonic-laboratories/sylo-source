// A task's slot was called `remote-task:` before the rename: what the old build kept is moved across once, under the new name, and the old slot is gone.
import { afterEach, describe, expect, it, vi } from "vitest";

import { closeCache, dropCached, openCache, readCached, writeCached } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { isKeptTask, type KeptTask, readKeptTask, slotOfTask } from "./task-kept";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => void bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => void texts.set(key, value),
    remove: (key) => {
      bytes.delete(key);
      texts.delete(key);
    },
    clear: () => {
      bytes.clear();
      texts.clear();
    },
  };
}
const sealer: CacheSealer = { owner: "a.d1", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

const kept = (at: number): KeptTask => ({
  v: 2,
  host: "h1",
  session: "s1",
  task: "t1",
  lines: ["one", "two"],
  top: 1,
  earlier: false,
  cursor: 2,
  cuts: [{ at: 0, before: 1 }],
  at,
});

afterEach(() => closeCache({ wipe: true }));

describe("a task's slot kept by the build before the rename", () => {
  const old = "remote-task:h1:s1.t1";

  it("is read from the old name once, written under the new one and dropped", () => {
    openCache(sealer, shelf());
    const now = Date.now();
    expect(writeCached(old, kept(now))).toBe(true);
    expect(slotOfTask("h1", "s1", "t1")).toBe("code-task:h1:s1.t1");

    expect(readKeptTask("h1", "s1", "t1", now)?.lines).toEqual(["one", "two"]);
    expect(readCached("code-task:h1:s1.t1", isKeptTask)?.lines).toEqual(["one", "two"]);
    expect(readCached(old, isKeptTask)).toBeUndefined();
    dropCached("code-task:h1:s1.t1");
  });

  it("never lets the old slot win over the new one", () => {
    openCache(sealer, shelf());
    const now = Date.now();
    writeCached(old, { ...kept(now), lines: ["stale"] });
    writeCached("code-task:h1:s1.t1", kept(now));

    expect(readKeptTask("h1", "s1", "t1", now)?.lines).toEqual(["one", "two"]);
    expect(readCached(old, isKeptTask)).toBeUndefined();
  });
});
