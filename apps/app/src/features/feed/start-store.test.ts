import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "../../core/cache/cache";
import type { CacheSealer, CacheShelf } from "../../core/cache/sealed-cache";
import { forgetLocalIdeas } from "../ideas/live-store";
import { isFeedStartSlot, useFeedStart } from "./start-store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}
const sealer: CacheSealer = { owner: "me", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

let disk: CacheShelf;
const settleWrites = () => vi.advanceTimersByTime(WRITE_AFTER_MS + 1);
/** The app starts over: nothing in memory, the device's cache still holds what it held. */
function relaunch(): void {
  closeCache({ wipe: false });
  useFeedStart.getState().reset();
  openCache(sealer, disk);
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = shelf();
  useFeedStart.getState().reset();
  openCache(sealer, disk);
});
afterEach(() => {
  closeCache({ wipe: false });
  closeCache({ wipe: true });
  useFeedStart.getState().reset();
  vi.useRealTimers();
});

describe("Not now on the Feed's first-day block", () => {
  it("is kept across a relaunch", () => {
    useFeedStart.getState().hide();
    settleWrites();
    relaunch();
    expect(useFeedStart.getState().hidden).toBe(true);
  });

  it("is not kept when nothing was done", () => {
    settleWrites();
    relaunch();
    expect(useFeedStart.getState().hidden).toBe(false);
  });

  it("goes when the session ends, so the next person sees the block", () => {
    useFeedStart.getState().hide();
    settleWrites();
    forgetLocalIdeas();
    expect(useFeedStart.getState().hidden).toBe(false);
    // and the sign-out wipes the device's cache, so a relaunch does not bring it back
    closeCache({ wipe: true });
    openCache(sealer, disk);
    expect(useFeedStart.getState().hidden).toBe(false);
  });

  it("reads back only a kept flag of its version", () => {
    expect(isFeedStartSlot({ v: 1, hidden: true })).toBe(true);
    expect(isFeedStartSlot({ v: 2, hidden: true })).toBe(false);
    expect(isFeedStartSlot({ v: 1, hidden: "yes" })).toBe(false);
    expect(isFeedStartSlot(null)).toBe(false);
  });
});
