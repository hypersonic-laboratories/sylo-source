// A web login's cache key (./companion-cache.ts): it lives exactly as long as the login. Every way a login ends deletes it first, so what the cache kept is bytes
// nothing opens; a login that ends within a day ("Shared computer") keeps no cache; another login never opens this one's; two tabs make one key.
import { describe, expect, it } from "vitest";
import type { SignInClient } from "../auth/sign-in-client.ts";
import { memoryStore } from "../platform/device-store.ts";
import { type CacheKeyShelf, indexedDbCacheKeys, isCacheKey } from "./companion-cache.ts";
import { CompanionCore, type CompanionEnd } from "./companion-core.ts";
import { indexedDbShelf, type KeyShelf, keyStoreOf } from "./session-key.ts";
import { accountAndSylo, browserCrypto, fakeIndexedDb, HOURS_12, T0 } from "./test-companion.ts";

const subtle = globalThis.crypto.subtle;
const DAYS_30 = 30 * 24 * 3_600_000;
const SEALED = new TextEncoder().encode("the newest message");

const client = { signOut: async () => undefined } as unknown as SignInClient;

/** A browser's core over one IndexedDB, recording the order its key deletions were issued in. */
function browser(indexedDb = fakeIndexedDb(), store = memoryStore(), now = { at: T0 + 1000 }) {
  const events: string[] = [];
  const session = indexedDbShelf(indexedDb.factory);
  const watchedSession: KeyShelf = {
    get: () => session.get(),
    put: (pair) => session.put(pair),
    delete: async () => {
      events.push("session");
      await session.delete();
    },
  };
  const keys = indexedDbCacheKeys(indexedDb.factory);
  const watchedKeys: CacheKeyShelf = {
    ensure: (login, crypto, at) => keys.ensure(login, crypto, at),
    delete: async () => {
      events.push("cache");
      await keys.delete();
    },
  };
  const core = new CompanionCore({
    store,
    shelf: watchedSession,
    cacheKeys: watchedKeys,
    crypto: browserCrypto,
    client,
    subtle,
    now: () => now.at,
    storageManager: { persist: async () => true },
  });
  return { core, events, indexedDb, store, now };
}

/** A browser that is logged in for `lasting` ms. */
async function loggedIn(lasting: number, base = browser()) {
  const account = accountAndSylo();
  const key = await base.core.newSessionKey();
  const exp = T0 + lasting;
  const grant = account.grant(key.publicKey, exp);
  await base.core.keep(account.login(grant, exp));
  return { ...base, account };
}

/** What the cache's key record is, as the companion's database holds it: none, or the key. */
async function cacheRecord(indexedDb: ReturnType<typeof fakeIndexedDb>): Promise<unknown> {
  return keyStoreOf(indexedDb.factory).run<unknown>("readonly", (store) => store.get("cache"));
}

describe("a web login's cache key", () => {
  it("is made once for the login, not extractable, and opens what it sealed", async () => {
    const { core, indexedDb } = await loggedIn(DAYS_30);
    const cache = await core.cache();
    expect(cache?.owner).toMatch(/^web\./);
    const record = (await cacheRecord(indexedDb)) as { key: unknown };
    expect(isCacheKey(record.key)).toBe(true);
    const sealed = await cache?.atRest.seal("s:1", SEALED);
    expect(await cache?.atRest.open("s:1", sealed ?? new Uint8Array())).toEqual(SEALED);
    // asked again: the same answer, so a shelf is loaded under one codec
    expect(await core.cache()).toBe(cache);
  });

  it.each<CompanionEnd>([
    { reason: "ended" },
    { reason: "expired" },
    { reason: "removed" },
    { reason: "signed_out" },
    { reason: "lost" },
    { reason: "refused", code: "unknown" },
  ])("is deleted first when the login ends ($reason), and no cache opens after", async (how) => {
    const { core, events, indexedDb } = await loggedIn(DAYS_30);
    const cache = await core.cache();
    const sealed = await cache?.atRest.seal("s:1", SEALED);
    expect(await cacheRecord(indexedDb)).toBeDefined();
    events.length = 0;
    await core.end(how);
    expect(events.slice(0, 2)).toEqual(["cache", "session"]);
    expect(await cacheRecord(indexedDb)).toBeUndefined();
    expect(await core.cache()).toBeUndefined();
    // what it sealed opens under no key any more: a new login makes its own
    expect(sealed).toBeDefined();
  });

  it("is deleted when a launch finds the login past its end", async () => {
    const first = await loggedIn(DAYS_30);
    await first.core.cache();
    expect(await cacheRecord(first.indexedDb)).toBeDefined();
    const later = browser(first.indexedDb, first.store, { at: T0 + DAYS_30 + 1 });
    expect(await later.core.load()).toBeUndefined();
    expect(await later.core.cache()).toBeUndefined();
    expect(await cacheRecord(first.indexedDb)).toBeUndefined();
  });

  it("is not kept for a login that ends within a day: a Shared computer keeps nothing, and a key already there goes", async () => {
    const { core, indexedDb } = await loggedIn(HOURS_12);
    // a key an earlier run made for this login, before it came within a day of its end
    await indexedDbCacheKeys(indexedDb.factory).ensure({ account: "a", grant: "g" }, subtle, T0);
    expect(await cacheRecord(indexedDb)).toBeDefined();
    expect(await core.cache()).toBeUndefined();
    expect(await cacheRecord(indexedDb)).toBeUndefined();
  });

  it("is not another login's: a new pairing deletes the key, and its cache opens nothing of the last one's", async () => {
    const one = await loggedIn(DAYS_30);
    const first = await one.core.cache();
    const sealed = await first?.atRest.seal("s:1", SEALED);
    const key = await one.core.newSessionKey();
    expect(await cacheRecord(one.indexedDb)).toBeUndefined();
    const grant = one.account.grant(key.publicKey, T0 + DAYS_30);
    await one.core.keep(one.account.login(grant, T0 + DAYS_30));
    const second = await one.core.cache();
    expect(second?.owner).not.toBe(first?.owner);
    expect(await second?.atRest.open("s:1", sealed ?? new Uint8Array())).toBeUndefined();
  });

  it("is one key for two tabs of the same login", async () => {
    const one = await loggedIn(DAYS_30);
    const other = browser(one.indexedDb, one.store, one.now);
    await other.core.load();
    const [mine, theirs] = await Promise.all([one.core.cache(), other.core.cache()]);
    const sealed = await mine?.atRest.seal("s:1", SEALED);
    expect(await theirs?.atRest.open("s:1", sealed ?? new Uint8Array())).toEqual(SEALED);
  });

  it("is dropped when what is kept is not a key made as ours are", async () => {
    const one = await loggedIn(DAYS_30);
    const login = { account: "", grant: "" };
    const loaded = await one.core.load();
    login.account = loaded?.account ?? "";
    login.grant = loaded?.id ?? "";
    const extractable = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    await keyStoreOf(one.indexedDb.factory).run("readwrite", (store) => store.put({ key: extractable, ...login, made: T0 }, "cache"));
    const cache = await one.core.cache();
    expect(cache).toBeDefined();
    const record = (await cacheRecord(one.indexedDb)) as { key: unknown };
    expect(isCacheKey(record.key)).toBe(true);
  });
});
