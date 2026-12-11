// On the web the app's seal seals nothing (its IndexedDB shelf encrypts under a codec of its own), so Remote keeps its sessions in memory there: this
// runs the real web login path and reads every byte the page's IndexedDB holds for a marker.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined } }));

// biome-ignore-end lint/style/useNamingConvention: the modules' own names

import { closeCache, openCacheSealedAtRest, startPageForTests } from "@/core/cache/cache";
import { fakeIdb } from "@/core/cache/test-idb";
import { atRestUnder } from "@/core/companion/companion-cache";
import { bindCodeCache, cachedOutbox, cachedThread, codeCache, flushThreads, saveOutbox, saveThreadSoon } from "./cache";
import { blockN } from "./fixture";
import { blocksToRows } from "./rows";

// biome-ignore-start lint/security/noSecrets: made-up markers that only look random to the check
const MARKER = "Lisbon weekend 9c2f6e1a40d7b835";
const SENT = "unsent words 51d0a7c3e9b2";
// biome-ignore-end lint/security/noSecrets: made-up markers that only look random to the check

const subtle = globalThis.crypto.subtle;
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

describe("Remote's data on the web", () => {
  it("lies in no IndexedDB database, readable or not, and is still there for the page", async () => {
    const idb = fakeIdb();
    startPageForTests(() => idb);
    bindCodeCache();
    const key = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    expect(await openCacheSealedAtRest({ owner: "web.acct.grant", atRest: atRestUnder(subtle, key) })).toBe(true);
    expect(codeCache()).toBeDefined();

    saveThreadSoon("h1.s1", blocksToRows([blockN(0, { text: MARKER })]), { cursor: { epoch: 1, seq: 1 }, hasOlder: false });
    flushThreads();
    saveOutbox("h1.s1", [{ key: "k1", text: SENT, at: 1 }]);
    expect(cachedThread("h1.s1")?.rows).toHaveLength(1);
    expect(cachedOutbox("h1.s1")).toHaveLength(1);
    await later(20);

    // no database of Remote's, and nothing of it in the app's own: not as text, not as bytes
    expect(idb.values("sylo-remote")).toHaveLength(0);
    for (const name of ["sylo-cache", "sylo-remote"]) {
      const disk = idb
        .values(name)
        .map((v) => (typeof v === "string" ? v : new TextDecoder("latin1").decode(v as Uint8Array)))
        .join("\n");
      for (const secret of [MARKER, SENT, "Lisbon", "unsent", "remote-c:"]) expect(disk.includes(secret)).toBe(false);
    }
  });
});
