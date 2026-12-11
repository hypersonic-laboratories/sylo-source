// What Remote's cache holds in memory beside the shelf: a hash of what was kept (never the rows' JSON), the last few sessions read (not every one), and one
// write-out of the rows for each save.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined } }));

import { cachedThread, closeCodeCache, codeCache, flushThreads, heldSizes, MEMORY_THREADS, openCodeCache, peekedThread, saveThreadSoon } from "./cache";
import { blockN } from "./fixture";
import { blocksToRows } from "./rows";
import { fakeSealer, memoryShelf } from "./test-rig";

beforeEach(() => {
  closeCodeCache(true);
});

const rowsOf = (text: string) => blocksToRows([blockN(0, { text })]);

describe("what the cache keeps in memory", () => {
  it("holds a short hash of a saved session, never its JSON, and a save of the same rows writes once", () => {
    const shelf = memoryShelf();
    openCodeCache(fakeSealer(), shelf);
    const big = rowsOf("x".repeat(50_000));
    saveThreadSoon("h1.s1", big, { hasOlder: false });
    flushThreads();
    const sealed = shelf.raw().length + shelf.rawText().length;
    expect(heldSizes().written).toHaveLength(1);
    for (const v of heldSizes().written) expect(v.length).toBeLessThanOrEqual(32);
    saveThreadSoon("h1.s1", big, { hasOlder: false });
    const write = vi.spyOn(codeCache() as NonNullable<ReturnType<typeof codeCache>>, "writeThread");
    flushThreads();
    expect(write).not.toHaveBeenCalled();
    saveThreadSoon("h1.s1", rowsOf("y".repeat(50_000)), { hasOlder: false });
    flushThreads();
    expect(write).toHaveBeenCalledTimes(1);
    expect(shelf.raw().length + shelf.rawText().length).toBeGreaterThanOrEqual(sealed);
  });

  it("stringifies a save's rows once, and what it writes reads back the same", () => {
    const shelf = memoryShelf();
    openCodeCache(fakeSealer(), shelf);
    const stringify = vi.spyOn(JSON, "stringify");
    saveThreadSoon("h1.s1", rowsOf("one"), { cursor: { epoch: 1, seq: 4 }, hasOlder: true });
    flushThreads();
    const ofRows = stringify.mock.calls.filter(([v]) => Array.isArray(v) && v.some((r) => (r as { kind?: string }).kind !== undefined)).length;
    stringify.mockRestore();
    expect(ofRows).toBe(1);
    closeCodeCache(false);
    openCodeCache(fakeSealer(), shelf);
    const snap = codeCache()?.readThread("h1.s1");
    expect(snap?.rows.map((r) => r.kind)).toEqual(["user"]);
    expect(snap?.cursor).toEqual({ epoch: 1, seq: 4 });
    expect(snap?.hasOlder).toBe(true);
  });

  it("holds at most three read sessions in memory, the last used", () => {
    const shelf = memoryShelf();
    openCodeCache(fakeSealer(), shelf);
    const cache = codeCache() as NonNullable<ReturnType<typeof codeCache>>;
    for (let i = 0; i < 6; i++) cache.writeThread(`h1.s${i}`, rowsOf(`r${i}`), { hasOlder: false });
    expect(cache.stats().held).toBe(3);
    for (let i = 0; i < 6; i++) expect(cachedThread(`h1.s${i}`)?.rows).toHaveLength(1);
    expect(cache.stats().held).toBe(3);
    expect(cache.stats().threads).toBe(6);
    expect(MEMORY_THREADS).toBe(3);
  });

  it("reads a session for a search without changing which three stay in memory", () => {
    openCodeCache(fakeSealer(), memoryShelf());
    const cache = codeCache() as NonNullable<ReturnType<typeof codeCache>>;
    for (let i = 0; i < 6; i++) cache.writeThread(`h1.s${i}`, rowsOf(`r${i}`), { hasOlder: false });
    for (let i = 0; i < 3; i++) expect(peekedThread(`h1.s${i}`)?.rows).toHaveLength(1);
    const parse = vi.spyOn(JSON, "parse");
    for (let i = 3; i < 6; i++) expect(cachedThread(`h1.s${i}`)?.rows).toHaveLength(1);
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });
});
