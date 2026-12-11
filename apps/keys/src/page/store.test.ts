// The key page's IndexedDB store (store.ts), against a fake IndexedDB that does what a browser does to a page's storage.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeIdb } from "./indexeddb.fixture.ts";
import { DEADLINE_MS, indexedStore, StoreError } from "./store.ts";

const bytes = (...values: number[]) => new Uint8Array(values);
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const ENTRIES = { device: bytes(1, 2), "sealed-credential": bytes(3), "sealed-recipient": bytes(4, 5, 6) };

afterEach(() => {
  vi.useRealTimers();
});

function setUp() {
  const idb = new FakeIdb();
  const store = indexedStore(idb.asFactory());
  const lost = vi.fn();
  store.onLost?.(lost);
  return { idb, store, lost };
}

describe("the key page's store", () => {
  it("stores what it is given and reads it back, and reads nothing for a name it hasn't", async () => {
    const { store } = setUp();
    expect(await store.get("device")).toBeUndefined();
    await store.put(ENTRIES);
    expect(await store.get("device")).toEqual(bytes(1, 2));
    expect(await store.get("sealed-recipient")).toEqual(bytes(4, 5, 6));
    expect(await store.get("other")).toBeUndefined();
  });

  it("writes every name of a call in one transaction, so a registration is stored whole or not at all", async () => {
    const { idb, store } = setUp();
    await store.put(ENTRIES);
    const writes = idb.transactions.filter((transaction) => transaction.mode === "readwrite");
    expect(writes.map((transaction) => transaction.wrote.sort())).toEqual([["device", "sealed-credential", "sealed-recipient"]]);
    // A write the browser aborts leaves none of the three.
    const fresh = setUp();
    fresh.idb.quotaExceeded = true;
    await expect(fresh.store.put(ENTRIES)).rejects.toBeInstanceOf(StoreError);
    expect([...(fresh.idb.data?.keys() ?? [])]).toEqual([]);
  });

  it("removes only names it may rewrite, leaving every other name stored", async () => {
    const { store } = setUp();
    await store.put(ENTRIES);
    await store.replace({ "pending-retire": bytes(9) });
    await store.remove(["pending-retire"]);
    expect(await store.get("pending-retire")).toBeUndefined();
    expect(await store.get("device")).toEqual(bytes(1, 2));
    await expect(store.remove(["device"])).rejects.toBeInstanceOf(StoreError);
    expect(await store.get("device")).toEqual(bytes(1, 2));
  });

  it("writes add-only: a name that is stored already fails the whole write, and the stored records stay as they were", async () => {
    const { store } = setUp();
    await store.put(ENTRIES);
    const failure = await store.put({ device: bytes(9, 9), "sealed-credential": bytes(8) }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StoreError);
    expect(((failure as Error).cause as DOMException).name).toBe("ConstraintError");
    expect(await store.get("device")).toEqual(bytes(1, 2));
    expect(await store.get("sealed-credential")).toEqual(bytes(3));
    // A write with a new name beside a stored one fails whole too: the new name is not written.
    await expect(store.put({ extra: bytes(7), device: bytes(9) })).rejects.toBeInstanceOf(StoreError);
    expect(await store.get("extra")).toBeUndefined();
  });

  it("resolves a write only once it has committed, and rejects one the browser aborts (a quota)", async () => {
    const { idb, store } = setUp();
    await store.get("device");
    const release = idb.holdCommits();
    let state = "pending";
    const written = store.put(ENTRIES).then(
      () => {
        state = "resolved";
      },
      () => {
        state = "rejected";
      },
    );
    await later();
    await later();
    expect(state).toBe("pending");
    expect(idb.data?.size).toBe(0);
    release();
    await written;
    expect([state, idb.data?.size]).toEqual(["resolved", 3]);
    idb.quotaExceeded = true;
    await expect(store.put({ device: bytes(9) })).rejects.toMatchObject({ name: "StoreError" });
    expect(await store.get("device")).toEqual(bytes(1, 2));
  });

  it("fails with its own error, never a browser's AbortError, which the page would take for the person's cancel", async () => {
    const { idb, store } = setUp();
    await store.get("device");
    idb.quotaExceeded = true;
    const failure = await store.put(ENTRIES).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StoreError);
    expect((failure as Error).name).toBe("StoreError");
    expect(((failure as Error).cause as DOMException).name).toBe("QuotaExceededError");
  });

  it("closes its connection when another tab deletes or upgrades the database, says so, and opens afresh at the next use", async () => {
    const { idb, store, lost } = setUp();
    await store.put(ENTRIES);
    expect(idb.connections.size).toBe(1);
    expect(idb.deleteFromOtherTab()).toBe(false);
    expect(idb.connections.size).toBe(0);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(await store.get("device")).toBeUndefined();
    expect(idb.connections.size).toBe(1);
    await store.put(ENTRIES);
    expect(await store.get("device")).toEqual(bytes(1, 2));
  });

  it("says so when the browser closes the connection under it (site data cleared or evicted), and opens afresh at the next use", async () => {
    const { idb, store, lost } = setUp();
    await store.put(ENTRIES);
    idb.clearData();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(await store.get("device")).toBeUndefined();
    await store.put(ENTRIES);
    expect(await store.get("sealed-credential")).toEqual(bytes(3));
  });

  it("lets go of a connection that was closed with no event, and says so", async () => {
    const { idb, store, lost } = setUp();
    await store.put(ENTRIES);
    idb.closeQuietly();
    await expect(store.get("device")).rejects.toBeInstanceOf(StoreError);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(await store.get("device")).toEqual(bytes(1, 2));
  });

  it("fails an open that is blocked, and closes the connection that request makes later, leaving the next open its own", async () => {
    const { idb, store, lost } = setUp();
    await store.put(ENTRIES);
    idb.deleteFromOtherTab();
    idb.blockOpens = true;
    await expect(store.get("device")).rejects.toMatchObject({ name: "StoreError", message: expect.stringContaining("blocked") });
    idb.finishOpen();
    // The late connection was closed, not left open for a delete or an upgrade to wait on.
    expect(idb.connections.size).toBe(0);
    const before = lost.mock.calls.length;
    expect(await store.get("device")).toBeUndefined();
    await store.put(ENTRIES);
    expect(idb.connections.size).toBe(1);
    // A late connection's own events don't touch the live one's state: the live one still answers, and is lost when it is.
    expect(await store.get("device")).toEqual(bytes(1, 2));
    expect(lost.mock.calls.length).toBe(before);
  });

  it("fails an open that never answers, a read after it, and a write that never commits (which it aborts), each at the deadline", async () => {
    vi.useFakeTimers();
    const { idb, store } = setUp();
    idb.hangOpens = true;
    const opening = store.get("device").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);
    expect(await opening).toMatchObject({ name: "StoreError", message: expect.stringContaining("timed out") });
    idb.finishOpen();
    expect(idb.connections.size).toBe(0);
    await store.get("device");
    idb.holdCommits();
    const writing = store.put(ENTRIES).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);
    expect(await writing).toMatchObject({ name: "StoreError", message: expect.stringContaining("write timed out") });
    expect(idb.transactions.at(-1)?.outcome).toBe("aborted");
    expect(idb.data?.size).toBe(0);
  });
});
