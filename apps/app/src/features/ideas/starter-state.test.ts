import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "../../core/cache/cache";
import type { CacheSealer, CacheShelf } from "../../core/cache/sealed-cache";
import { forgetLocalIdeas } from "./live-store";
import { isStarterSlot, STARTER_VERSION, useStarterState } from "./starter-state";
import { allStarters } from "./starters";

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
const [a, b, c] = allStarters().map((s) => s.id);
if (a === undefined || b === undefined || c === undefined) throw new Error("no starters");

let disk: CacheShelf;
const settleWrites = () => vi.advanceTimersByTime(WRITE_AFTER_MS + 1);
/** The app starts over: nothing in memory, the device's cache still holds what it held. */
function relaunch(): void {
  closeCache({ wipe: false });
  useStarterState.getState().reset();
  openCache(sealer, disk);
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = shelf();
  useStarterState.getState().reset();
  openCache(sealer, disk);
});
afterEach(() => {
  closeCache({ wipe: false });
  closeCache({ wipe: true });
  useStarterState.getState().reset();
  vi.useRealTimers();
});

describe("what was done to the starter ideas", () => {
  it("keeps what was sent away and what was liked across a relaunch", () => {
    useStarterState.getState().leave(a);
    useStarterState.getState().like(b, true);
    settleWrites();
    relaunch();
    expect(useStarterState.getState().gone).toEqual([a]);
    expect(useStarterState.getState().liked).toEqual([b]);
  });

  it("brings one back with Undo, and a thumb Let's do it gave goes with it, and the cache follows", () => {
    useStarterState.getState().leave(a);
    useStarterState.getState().like(a, true);
    settleWrites();
    useStarterState.getState().bring(a, true);
    settleWrites();
    relaunch();
    expect(useStarterState.getState().gone).toEqual([]);
    expect(useStarterState.getState().liked).toEqual([]);
  });

  it("counts a starter once however often it is sent away, and takes a thumb back", () => {
    useStarterState.getState().leave(c);
    useStarterState.getState().leave(c);
    useStarterState.getState().like(c, true);
    useStarterState.getState().like(c, true);
    expect(useStarterState.getState().gone).toEqual([c]);
    expect(useStarterState.getState().liked).toEqual([c]);
    useStarterState.getState().like(c, false);
    expect(useStarterState.getState().liked).toEqual([]);
  });

  it("goes when the session ends, so the next person starts with every starter", () => {
    useStarterState.getState().leave(a);
    forgetLocalIdeas();
    expect(useStarterState.getState().gone).toEqual([]);
  });

  it("drops an id this build no longer knows and keeps the rest, so one renamed starter does not bring back every one sent away", () => {
    expect(isStarterSlot({ v: STARTER_VERSION, gone: [a, "starter-no-such"], liked: ["starter-also-gone"] })).toBe(true);
    useStarterState.setState({ gone: [a, "starter-no-such", b], liked: ["starter-also-gone", c] });
    settleWrites();
    relaunch();
    expect(useStarterState.getState().gone).toEqual([a, b]);
    expect(useStarterState.getState().liked).toEqual([c]);
  });

  it("reads back lists of ids of this version", () => {
    expect(isStarterSlot({ v: STARTER_VERSION, gone: [a], liked: [] })).toBe(true);
    expect(isStarterSlot({ v: 2, gone: [], liked: [] })).toBe(false);
    expect(isStarterSlot({ v: STARTER_VERSION, gone: [1], liked: [] })).toBe(false);
    expect(isStarterSlot({ v: STARTER_VERSION, gone: [] })).toBe(false);
    expect(isStarterSlot(null)).toBe(false);
  });
});
