// The copy as this device opens it (./device-copy.ts): on the app's own shelf for it, and let go of when the cache is wiped (signing out, another account).
import { describe, expect, it, vi } from "vitest";
import { closeCache } from "../cache/cache.ts";
import type { CacheSealer } from "../cache/sealed-cache.ts";
import { shelfNamed, VAULT_COPY_SHELF, wipeCount } from "../cache/shelf.ts";
import { deviceVaultCopy } from "./device-copy.ts";

// the shelves (MMKV) are a native module; these tests hand it an in-memory one
const kv = vi.hoisted(() => new Map<string, Map<string, ArrayBuffer | string>>());
vi.mock("react-native-mmkv", () => ({
  // biome-ignore lint/style/useNamingConvention: the module's own name.
  createMMKV: ({ id }: { id: string }) => {
    const held = kv.get(id) ?? new Map<string, ArrayBuffer | string>();
    kv.set(id, held);
    return {
      getBuffer: (key: string) => {
        const value = held.get(key);
        return typeof value === "string" ? undefined : value;
      },
      getString: (key: string) => {
        const value = held.get(key);
        return typeof value === "string" ? value : undefined;
      },
      set: (key: string, value: ArrayBuffer | string) => void held.set(key, value),
      remove: (key: string) => void held.delete(key),
      clearAll: () => held.clear(),
    };
  },
}));

const sealer: CacheSealer = { owner: "account.device", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };
const ids = Array.from({ length: 300 }, (_, at) => `${String.fromCharCode(65 + (at % 26))}${String.fromCharCode(97 + ((at * 7) % 26))}${at}`);
const entries = () => kv.get(VAULT_COPY_SHELF)?.size ?? 0;

describe("the vault's copy as this device opens it", () => {
  it("keeps the records on the vault's own shelf, and a wipe of the cache leaves nothing of them, though a write was under way and another is asked for", async () => {
    const copy = await deviceVaultCopy(async () => sealer);
    expect(copy).toBeDefined();
    expect(shelfNamed(VAULT_COPY_SHELF)).toBeDefined();
    for (const id of ids) {
      copy?.put({ kind: "login", id, version: 1, envelope: new Uint8Array([1, 2, 3]) });
    }
    copy?.setCursor(4);
    await copy?.flushNow();
    expect(entries()).toBeGreaterThan(2);
    const born = wipeCount();
    // more waits to be written, and a write is under way when the person signs out
    copy?.put({ kind: "login", id: "Zlate", version: 1, envelope: new Uint8Array([9]) });
    let paused = 0;
    const flushing = copy?.flush(async () => {
      paused += 1;
      if (paused === 1) {
        closeCache({ wipe: true });
      }
    });
    await flushing;
    expect(wipeCount()).toBe(born + 1);
    expect(entries()).toBe(0);
    copy?.put({ kind: "login", id: "Zlater", version: 1, envelope: new Uint8Array([9]) });
    copy?.setCursor(5);
    await copy?.flushNow();
    await copy?.flush(async () => undefined);
    expect(entries()).toBe(0);
    expect(copy?.slots()).toEqual([]);
    // the account after takes the shelf as a new copy, empty
    const next = await deviceVaultCopy(async () => sealer);
    expect(next?.slots()).toEqual([]);
    expect(next?.cursor()).toBeUndefined();
    await next?.close();
  });

  it("is none where there are no keys to seal with", async () => {
    expect(await deviceVaultCopy(async () => undefined)).toBeUndefined();
  });
});
