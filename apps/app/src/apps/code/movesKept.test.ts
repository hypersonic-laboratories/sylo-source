// "Waiting for them to finish" survives a reload: the queued moves are kept in the sealed cache and come back when it opens, and a cancelled one does not.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { resetMoves, useMoves } from "./data/moves";
import { keepMoves } from "./movesKept";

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

beforeEach(() => {
  vi.useFakeTimers();
  resetMoves();
});
afterEach(() => {
  closeCache({ wipe: true });
  vi.useRealTimers();
});

describe("a queued move across a reload", () => {
  it("is back when the cache opens again, and a cancel is kept too", async () => {
    const where = shelf();
    const stop = keepMoves();
    openCache(sealer, where);
    useMoves.setState({ queued: { s1: true, s2: true } });
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    closeCache({ wipe: false });
    stop();

    resetMoves();
    const again = keepMoves();
    openCache(sealer, where);
    expect(useMoves.getState().queued).toEqual({ s1: true, s2: true });

    useMoves.setState({ queued: { s2: true } });
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    closeCache({ wipe: false });
    again();

    resetMoves();
    const last = keepMoves();
    openCache(sealer, where);
    expect(useMoves.getState().queued).toEqual({ s2: true });
    last();
  });
});
