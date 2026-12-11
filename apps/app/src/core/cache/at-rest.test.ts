// A web login's cache (core/companion/companion-cache.ts): the shelf encrypts what it puts in IndexedDB, so a login with no device keys still keeps nothing readable
// on disk. These tests hold the one boundary for that: the cache over a shelf that holds what it is given as it is is opened only by `openCacheSealedAtRest`,
// which loads the shelf with its codec; and the codec is in order with the shelf's writes (a clear lands after the puts before it, a closed shelf writes nothing).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atRestUnder } from "../companion/companion-cache.ts";
import { closeCache, openCacheSealedAtRest, prepareShelf, readCached, startPageForTests, writeCached } from "./cache.ts";
import { type AtRest, loadIdbShelf } from "./idb-shelf.ts";
import { type FakeIdb, fakeIdb } from "./test-idb.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names

const subtle = globalThis.crypto.subtle;
// biome-ignore-start lint/security/noSecrets: made-up markers that only look random to the check
const OWNER = "web.account-a.grant-1.7e3c91d5a20b84f6";
const MARKER = "Lisbon weekend 9c2f6e1a40d7b835";
const BYTES_MARKER = "bytes marker a93e61f0d4c7285b";
// biome-ignore-end lint/security/noSecrets: made-up markers that only look random to the check
const SHELF = "sylo-cache";

const aKey = () => subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const codec = async (): Promise<AtRest> => atRestUnder(subtle, await aKey());

/** Everything on disk as text, whatever it is: what someone reading the browser's profile folder would see. */
const diskText = (idb: FakeIdb, name = SHELF) =>
  idb
    .values(name)
    .map((value) => (typeof value === "string" ? value : new TextDecoder("latin1").decode(value as Uint8Array)))
    .join("\n");

/** Microtasks only: an encryption (a thread pool's answer) is still in flight after these. */
async function ticks(): Promise<void> {
  for (let n = 0; n < 30; n += 1) {
    await Promise.resolve();
  }
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  vi.stubGlobal("document", {});
});
afterEach(async () => {
  closeCache({ wipe: true });
  await later(5);
  startPageForTests(() => undefined);
  vi.unstubAllGlobals();
});

describe("a shelf that encrypts at rest", () => {
  it("holds nothing readable on disk: no text value, and none of what was put in", async () => {
    const idb = fakeIdb();
    const shelf = await loadIdbShelf(SHELF, idb, await codec());
    shelf?.setText("owner", OWNER);
    shelf?.setText("title", MARKER);
    shelf?.setBytes("s:1", new TextEncoder().encode(BYTES_MARKER));
    await shelf?.settled();
    const values = idb.values(SHELF);
    expect(values).toHaveLength(3);
    expect(values.every((value) => value instanceof Uint8Array)).toBe(true);
    const text = diskText(idb);
    for (const marker of [OWNER, MARKER, BYTES_MARKER]) {
      expect(text.includes(marker)).toBe(false);
    }
  });

  it("reads back under the same key after a reload, text as text and bytes as bytes", async () => {
    const idb = fakeIdb();
    const at = await codec();
    const first = await loadIdbShelf(SHELF, idb, at);
    first?.setText("owner", OWNER);
    first?.setBytes("s:1", new Uint8Array([1, 2, 3]));
    await first?.settled();
    const second = await loadIdbShelf(SHELF, idb, at);
    expect(second?.getText("owner")).toBe(OWNER);
    expect(second?.getBytes("s:1")).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("opens nothing under another key, and nothing that was moved to another place", async () => {
    const idb = fakeIdb();
    const first = await loadIdbShelf(SHELF, idb, await codec());
    first?.setBytes("s:1", new Uint8Array([1]));
    first?.setBytes("s:2", new Uint8Array([2]));
    await first?.settled();
    const other = await loadIdbShelf(SHELF, idb, await codec());
    expect(other?.getBytes("s:1")).toBeUndefined();
    expect(other?.getBytes("s:2")).toBeUndefined();

    // swapped on disk under the right key: the authenticated data names the shelf key, so neither opens
    const at = await codec();
    const mine = fakeIdb();
    const shelf = await loadIdbShelf(SHELF, mine, at);
    shelf?.setBytes("s:1", new Uint8Array([1]));
    shelf?.setBytes("s:2", new Uint8Array([2]));
    await shelf?.settled();
    const store = mine.disk.get(SHELF)?.get("shelf");
    const one = store?.get("s:1");
    store?.set("s:1", store.get("s:2"));
    store?.set("s:2", one);
    const swapped = await loadIdbShelf(SHELF, mine, at);
    expect(swapped?.getBytes("s:1")).toBeUndefined();
    expect(swapped?.getBytes("s:2")).toBeUndefined();
  });

  it("lands a clear after the puts before it, even when they were still being encrypted", async () => {
    const idb = fakeIdb();
    const shelf = await loadIdbShelf(SHELF, idb, await codec());
    shelf?.setBytes("s:1", new Uint8Array([1]));
    // the batch holding the put is being encrypted now
    await ticks();
    shelf?.clear();
    await shelf?.settled();
    expect(idb.values(SHELF)).toEqual([]);
  });

  it("writes nothing once closed while a batch was being encrypted", async () => {
    const idb = fakeIdb();
    const shelf = await loadIdbShelf(SHELF, idb, await codec());
    shelf?.setBytes("s:1", new Uint8Array([1]));
    await ticks();
    shelf?.close();
    await later(30);
    expect(idb.values(SHELF)).toEqual([]);
  });
});

describe("the cache of a page with no device keys", () => {
  it("keeps what it is given only encrypted, and reads it back under its key", async () => {
    const idb = fakeIdb();
    const at = await codec();
    startPageForTests(() => idb);
    // something read this shelf without a codec first (a plain `prepareShelf`): the cache never lies on that read
    await prepareShelf();
    expect(await openCacheSealedAtRest({ owner: OWNER, atRest: at })).toBe(true);
    expect(writeCached("feed", { note: MARKER })).toBe(true);
    await later(30);
    expect(idb.values(SHELF).length).toBeGreaterThan(0);
    expect(diskText(idb).includes(MARKER)).toBe(false);
    expect(diskText(idb).includes(OWNER)).toBe(false);

    closeCache({ wipe: false });
    await later(5);
    startPageForTests(() => idb);
    expect(await openCacheSealedAtRest({ owner: OWNER, atRest: at })).toBe(true);
    expect(readCached("feed", (value): value is { note: string } => typeof value === "object" && value !== null)).toEqual({ note: MARKER });
  });

  it("opens nothing for another login's key, and keeps nothing where the page has no IndexedDB", async () => {
    const idb = fakeIdb();
    startPageForTests(() => idb);
    expect(await openCacheSealedAtRest({ owner: OWNER, atRest: await codec() })).toBe(true);
    writeCached("feed", { note: MARKER });
    await later(30);
    closeCache({ wipe: false });
    await later(5);
    startPageForTests(() => idb);
    expect(await openCacheSealedAtRest({ owner: OWNER, atRest: await codec() })).toBe(true);
    expect(readCached("feed", (value): value is object => typeof value === "object")).toBeUndefined();

    closeCache({ wipe: false });
    startPageForTests(() => undefined);
    expect(await openCacheSealedAtRest({ owner: OWNER, atRest: await codec() })).toBe(false);
  });
});
