// The cache's keepers across a wipe (./cache.ts): what a store had waiting for the last account never reaches the next account's shelf.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealedVaultCopy } from "../vault/vault-copy.ts";
import { closeCache, flushedCache, keepInCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "./cache.ts";
import type { CacheSealer, CacheShelf } from "./sealed-cache.ts";
import { wipeCount } from "./shelf.ts";

// the cache's own shelf (MMKV) is a native module; these tests hand it an in-memory one
// biome-ignore lint/style/useNamingConvention: the module's own name.
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => {
      bytes.set(key, value);
    },
    getText: (key) => texts.get(key),
    setText: (key, value) => {
      texts.set(key, value);
    },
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

const sealer = (owner: string): CacheSealer => ({ owner, seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope });
const isNames = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function store(initial: string[]) {
  let state = { names: initial };
  const listeners = new Set<(s: typeof state, p: typeof state) => void>();
  return {
    getState: () => state,
    subscribe: (listener: (s: typeof state, p: typeof state) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(names: string[]) {
      const previous = state;
      state = { names };
      for (const listener of listeners) {
        listener(state, previous);
      }
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  closeCache({ wipe: true });
  vi.useRealTimers();
});

describe("a slot that was renamed", () => {
  const keepAs = (names: ReturnType<typeof store>) =>
    keepInCache(names, "new-names", {
      renamedFrom: "old-names",
      pick: (s) => s.names,
      isValue: isNames,
      restore: (kept) => names.set(kept),
      hasLive: () => false,
    });

  it("restores what the old slot kept, writes it under the new name and removes the old one", () => {
    const where = shelf();
    openCache(sealer("a.d1"), where);
    expect(writeCached("old-names", ["kept before"])).toBe(true);
    closeCache({ wipe: false });
    const names = store([]);
    const stop = keepAs(names);
    openCache(sealer("a.d1"), where);

    expect(names.getState().names).toEqual(["kept before"]);
    expect(readCached("new-names", isNames)).toEqual(["kept before"]);
    expect(readCached("old-names", isNames)).toBeUndefined();
    stop();
  });

  it("prefers the new slot when both exist, and never reads the old one again", () => {
    const where = shelf();
    openCache(sealer("a.d1"), where);
    writeCached("old-names", ["stale"]);
    writeCached("new-names", ["current"]);
    closeCache({ wipe: false });
    const names = store([]);
    const stop = keepAs(names);
    openCache(sealer("a.d1"), where);

    expect(names.getState().names).toEqual(["current"]);
    stop();
  });
});

describe("a wipe and the stores that keep a slot", () => {
  const keep = (names: ReturnType<typeof store>) =>
    keepInCache(names, "names", { pick: (s) => s.names, isValue: isNames, restore: (kept) => names.set(kept), hasLive: (s) => s.names.length > 0 });

  it("drops a change still waiting, so it never lands on the next account's shelf", () => {
    const where = shelf();
    const names = store([]);
    const stop = keep(names);
    openCache(sealer("a.d1"), where);
    names.set(["from account a"]);

    closeCache({ wipe: true });
    openCache(sealer("b.d1"), where);
    vi.advanceTimersByTime(WRITE_AFTER_MS * 2);

    expect(readCached("names", isNames)).toBeUndefined();
    stop();
  });

  it("writes a change made for the new account once the old one is gone", () => {
    const where = shelf();
    const names = store([]);
    const stop = keep(names);
    openCache(sealer("a.d1"), where);
    names.set(["from account a"]);
    closeCache({ wipe: true });
    openCache(sealer("b.d1"), where);

    names.set(["from account b"]);
    vi.advanceTimersByTime(WRITE_AFTER_MS * 2);

    expect(readCached("names", isNames)).toEqual(["from account b"]);
    stop();
  });

  it("restores nothing of the last account's entries for the next, and leaves none on the shelf", () => {
    const where = shelf();
    const written: string[] = [];
    const setBytes = where.setBytes;
    where.setBytes = (key, value) => {
      written.push(key);
      setBytes(key, value);
    };
    const names = store([]);
    const restored: string[][] = [];
    const stop = keepInCache(names, "names", {
      pick: (s) => s.names,
      isValue: isNames,
      restore: (kept) => {
        restored.push(kept);
        names.set(kept);
      },
      hasLive: (s) => s.names.length > 0,
    });
    openCache(sealer("a.x"), where);
    names.set(["from account a"]);
    vi.advanceTimersByTime(WRITE_AFTER_MS * 2);

    openCache(sealer("b.y"), where);

    expect(written.length).toBeGreaterThan(0);
    expect(restored).toEqual([]);
    expect(readCached("names", isNames)).toBeUndefined();
    expect(written.filter((key) => where.getBytes(key) !== undefined)).toEqual([]);
    stop();
  });

  it("still writes what a close without a wipe had waiting", () => {
    const where = shelf();
    const names = store([]);
    const stop = keep(names);
    openCache(sealer("a.d1"), where);
    names.set(["kept"]);

    closeCache({ wipe: false });
    openCache(sealer("a.d1"), where);

    expect(readCached("names", isNames)).toEqual(["kept"]);
    stop();
  });
});

describe("a slot the store no longer takes", () => {
  it("is said on the console once it is found, so a launch that waits for the network has a reason on record", () => {
    const where = shelf();
    const first = store([]);
    const stopFirst = keepInCache(first, "names", { pick: (s) => s.names, isValue: isNames, restore: (kept) => first.set(kept), hasLive: () => false });
    openCache(sealer("a.d1"), where);
    first.set(["kept"]);
    vi.advanceTimersByTime(WRITE_AFTER_MS * 2);
    closeCache({ wipe: false });
    stopFirst();

    const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const next = store([]);
    const never = (value: unknown): value is string[] => value === 7;
    const stop = keepInCache(next, "names", { pick: (s) => s.names, isValue: never, restore: (kept) => next.set(kept), hasLive: () => false });
    openCache(sealer("a.d1"), where);

    expect(said).toHaveBeenCalledWith("SYLO_CACHE rejected names");
    expect(next.getState().names).toEqual([]);
    said.mockRestore();
    stop();
  });

  it("says only the slot's kind, never the address a slot name may carry", () => {
    const where = shelf();
    const first = store([]);
    const stopFirst = keepInCache(first, "page:private-address", {
      pick: (s) => s.names,
      isValue: isNames,
      restore: (kept) => first.set(kept),
      hasLive: () => false,
    });
    openCache(sealer("a.d1"), where);
    first.set(["kept"]);
    vi.advanceTimersByTime(WRITE_AFTER_MS * 2);
    closeCache({ wipe: false });
    stopFirst();

    const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const next = store([]);
    const never = (value: unknown): value is string[] => value === 7;
    const stop = keepInCache(next, "page:private-address", { pick: (s) => s.names, isValue: never, restore: (kept) => next.set(kept), hasLive: () => false });
    openCache(sealer("a.d1"), where);
    expect(said).toHaveBeenCalledWith("SYLO_CACHE rejected page");
    expect(JSON.stringify(said.mock.calls)).not.toContain("private-address");
    said.mockRestore();
    stop();
  });

  it("says nothing for a slot that simply holds nothing yet", () => {
    const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const names = store([]);
    const stop = keepInCache(names, "names", { pick: (s) => s.names, isValue: isNames, restore: (kept) => names.set(kept), hasLive: () => false });
    openCache(sealer("a.d1"), shelf());
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
    stop();
  });
});

describe("a wipe and the vault's copy of its records", () => {
  it("leaves nothing of the copy on its shelf, though a write was under way and another is asked for after", async () => {
    const copyShelf = shelf();
    const born = wipeCount();
    const copy = sealedVaultCopy(copyShelf, sealer("a.d1"), undefined, () => wipeCount() === born);
    const ids = Array.from({ length: 300 }, (_, at) => `${String.fromCharCode(65 + (at % 26))}${String.fromCharCode(97 + ((at * 7) % 26))}${at}`);
    for (const id of ids) {
      copy.put({ kind: "login", id, version: 1, envelope: new Uint8Array([1, 2, 3]) });
    }
    copy.setCursor(4);
    let paused = 0;
    const flushing = copy.flush(async () => {
      paused += 1;
      if (paused === 2) {
        // signing out: the cache's wipe clears the shelves in the same commit as the vault's own cleanup
        closeCache({ wipe: true });
        copyShelf.clear();
      }
    });
    await flushing;
    copy.put({ kind: "login", id: "Zlate", version: 1, envelope: new Uint8Array([9]) });
    await copy.flushNow();
    await copy.flush(async () => undefined);
    expect(wipeCount()).toBe(born + 1);
    expect(copy.slots()).toEqual([]);
    // the shelf the copy lay on holds no entry at all
    let entries = 0;
    for (let key = 0; key < 400; key += 1) {
      entries += copyShelf.getBytes(`s:${key}`) === undefined ? 0 : 1;
    }
    expect(entries + (copyShelf.getBytes("index") === undefined ? 0 : 1)).toBe(0);
  });
});

describe("flushedCache", () => {
  it("writes what waits now, and resolves only once a shelf that writes behind has it on its disk", async () => {
    let onDisk: (() => void) | undefined;
    const where = {
      ...shelf(),
      settled: () =>
        new Promise<void>((resolve) => {
          onDisk = resolve;
        }),
    };
    const names = store([]);
    const stop = keepInCache(names, "names", {
      pick: (s) => s.names,
      isValue: isNames,
      restore: (kept) => names.set(kept),
      hasLive: (s) => s.names.length > 0,
    });
    openCache(sealer("a.d1"), where);
    names.set(["sent"]);
    // not yet written (the debounce has not run): the flush writes it now, and the promise waits for the disk
    expect(readCached("names", isNames)).toBeUndefined();
    let done = false;
    const flushed = flushedCache().then(() => {
      done = true;
    });
    expect(readCached("names", isNames)).toEqual(["sent"]);
    await Promise.resolve();
    expect(done).toBe(false);
    onDisk?.();
    await flushed;
    expect(done).toBe(true);
    stop();
  });

  it("resolves at once on a shelf that is on disk when it is written (a phone's)", async () => {
    openCache(sealer("a.d1"), shelf());
    await expect(flushedCache()).resolves.toBeUndefined();
  });
});
