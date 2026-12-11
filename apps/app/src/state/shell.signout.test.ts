// Signing out on the web (the session closes the cache with a wipe once no credential is left: session/owner.ts) leaves nothing of the person on
// the device: both the sealed cache in IndexedDB (core/cache/idb-shelf.ts) and the shell's unsealed snapshot (core/cache/shell-snapshot.ts) go in the one wipe.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, prepareShelf, startPageForTests, writeCached } from "@/core/cache/cache";
import type { CacheSealer } from "@/core/cache/sealed-cache";
import { SHELL_KEY } from "@/core/cache/shell-snapshot";
import { type FakeIdb, fakeIdb } from "@/core/cache/test-idb";

import { shell } from "./shell";
import { kv } from "./storage";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names

const SHELF = "sylo-cache";
const OWNER = "AAAAAAAAAAAAAAAAAAAAAA";

const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plaintext) => plaintext.map((b) => b ^ 0x5a),
  open: (_slot, envelope) => envelope.map((b) => b ^ 0x5a),
};

/** IndexedDB's write-behind settles: every microtask it queued has run. */
async function settle(): Promise<void> {
  for (let n = 0; n < 200; n += 1) {
    await Promise.resolve();
  }
}

let idb: FakeIdb;

beforeEach(async () => {
  // a web build: core/cache reads a `document` as the web
  vi.stubGlobal("document", {});
  idb = fakeIdb();
  startPageForTests(() => idb);
  await prepareShelf();
});
afterEach(async () => {
  closeCache({ wipe: true });
  await settle();
  startPageForTests(() => undefined);
  vi.unstubAllGlobals();
});

describe("signing out on the web", () => {
  it("clears the IndexedDB cache and the shell's snapshot in the one wipe", async () => {
    expect(openCache(sealer)).toBe(true);
    expect(writeCached("feed", { edition: "kept" })).toBe(true);
    shell.adopt(OWNER);
    shell.keepApps([
      { app: "chat", place: "tab" },
      { app: "feed", place: "tab" },
    ]);
    shell.flush();
    await settle();
    // both are on the device before the sign-out
    expect(idb.values(SHELF).length).toBeGreaterThan(0);
    expect(kv.getString(SHELL_KEY)).toBeDefined();

    closeCache({ wipe: true });
    await settle();

    expect(idb.values(SHELF)).toEqual([]);
    expect(kv.getString(SHELL_KEY)).toBeUndefined();
    expect(shell.entries()).toBeUndefined();
  });
});
