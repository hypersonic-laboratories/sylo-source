// A browser's login asks once for persistent storage after it is kept, so low disk can't evict its session key; a refusal, a rejection or a
// browser without the API leaves the login exactly as it was.
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { CompanionCore } from "./companion-core.ts";
import { requestPersistentStorage } from "./persistent-storage.ts";
import { indexedDbShelf } from "./session-key.ts";
import { accountAndSylo, browserCrypto, fakeIndexedDb, T0 } from "./test-companion.ts";

const subtle = globalThis.crypto.subtle;

async function keepLogin(storageManager: Parameters<typeof requestPersistentStorage>[0]) {
  const core = new CompanionCore({
    store: memoryStore(),
    shelf: indexedDbShelf(fakeIndexedDb().factory),
    crypto: browserCrypto,
    subtle,
    now: () => T0 + 1000,
    ...(storageManager === undefined ? {} : { storageManager }),
  });
  const key = await core.newSessionKey();
  const account = accountAndSylo();
  await core.keep(account.login(account.grant(key.publicKey)));
  return core;
}

describe("persistent storage for a kept login", () => {
  it("is asked for once when a login is kept, and not before", async () => {
    const persist = vi.fn(async () => true);
    const manager = { persist, persisted: async () => false };
    const core = new CompanionCore({
      store: memoryStore(),
      shelf: indexedDbShelf(fakeIndexedDb().factory),
      crypto: browserCrypto,
      subtle,
      storageManager: manager,
    });
    await core.newSessionKey();
    expect(persist).not.toHaveBeenCalled();
    const kept = await keepLogin(manager);
    await kept.load();
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
    const account = accountAndSylo();
    await kept.keep(account.login(account.grant((await kept.newSessionKey()).publicKey)));
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("keeps the login when persist rejects, is refused, or is missing", async () => {
    for (const manager of [{ persist: async () => Promise.reject(new Error("blocked")) }, { persist: async () => false }, {}, undefined]) {
      const core = await keepLogin(manager as never);
      expect(core.getSnapshot().state).toBe("kept");
      expect((await core.load())?.user).toBeDefined();
    }
  });

  it("skips the request when the origin is already persistent", async () => {
    const persist = vi.fn(async () => true);
    await requestPersistentStorage({ persist, persisted: async () => true });
    expect(persist).not.toHaveBeenCalled();
  });

  it("never throws, whatever the manager does", async () => {
    await expect(
      requestPersistentStorage({
        persist: () => {
          throw new Error("sync");
        },
      }),
    ).resolves.toBe("failed");
    await expect(requestPersistentStorage({ persisted: async () => Promise.reject(new Error("no")), persist: async () => true })).resolves.toBe("failed");
  });

  it("says what the browser answered, and stops waiting on a question left open", async () => {
    expect(await requestPersistentStorage({ persist: async () => true, persisted: async () => false })).toBe("granted");
    expect(await requestPersistentStorage({ persist: async () => true, persisted: async () => true })).toBe("kept");
    expect(await requestPersistentStorage({ persist: async () => false })).toBe("denied");
    expect(await requestPersistentStorage(undefined, 5)).toBe("unsupported");
    expect(await requestPersistentStorage({ persist: () => new Promise<boolean>(() => undefined) }, 5)).toBe("failed");
  });

  it("does not report a login kept until the browser has answered, and says so when it would not keep it", async () => {
    let answer: (granted: boolean) => void = () => undefined;
    const manager = { persist: () => new Promise<boolean>((resolve) => (answer = resolve)) };
    const core = new CompanionCore({
      store: memoryStore(),
      shelf: indexedDbShelf(fakeIndexedDb().factory),
      crypto: browserCrypto,
      subtle,
      now: () => T0 + 1000,
      storageManager: manager,
    });
    const key = await core.newSessionKey();
    const account = accountAndSylo();
    const keeping = core.keep(account.login(account.grant(key.publicKey)));
    await vi.waitFor(() => expect(core.getSnapshot().state).not.toBe("kept"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(core.getSnapshot().state).not.toBe("kept");
    answer(false);
    await keeping;
    expect(core.getSnapshot()).toMatchObject({ state: "kept", evictable: true });
  });

  it("reports a granted login kept with no warning, and a login read back on load kept at once", async () => {
    const granted = await keepLogin({ persist: async () => true, persisted: async () => false });
    expect(granted.getSnapshot()).toMatchObject({ state: "kept" });
    expect(granted.getSnapshot()).not.toHaveProperty("evictable");
    const store = memoryStore();
    const first = new CompanionCore({
      store,
      shelf: indexedDbShelf(fakeIndexedDb().factory),
      crypto: browserCrypto,
      subtle,
      now: () => T0 + 1000,
      storageManager: { persist: async () => true },
    });
    const account = accountAndSylo();
    await first.keep(account.login(account.grant((await first.newSessionKey()).publicKey)));
    const reread = new CompanionCore({
      store,
      shelf: indexedDbShelf(fakeIndexedDb().factory),
      crypto: browserCrypto,
      subtle,
      now: () => T0 + 1000,
      storageManager: { persist: async () => false },
    });
    await reread.load();
    expect(reread.getSnapshot().state).toBe("kept");
    await vi.waitFor(() => expect(reread.getSnapshot()).toMatchObject({ state: "kept", evictable: true }));
  });
});
