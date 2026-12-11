// Blocked people: the page's store and view over a stand-in people backend. Empty for everyone in this version; Unblock waits for the backend,
// and a refused one keeps the row.
import { describe, expect, it } from "vitest";
import type { Block, PeopleAnswer, PeopleBackend } from "@/core/people/backend";
import { blockRow, blocksView, createBlocks, shortAccount } from "./blocks";

// made-up account ids: b64u of 32 bytes
const A = `${"Q".repeat(42)}E`;
const B = `${"g".repeat(42)}A`;

function backend(list: PeopleAnswer<readonly Block[]>, unblock: PeopleAnswer<null> = { ok: true, value: null }) {
  const unblocked: string[] = [];
  const people: PeopleBackend = {
    listBlocks: async () => list,
    block: async () => ({ ok: false, reason: "network" }),
    unblock: async (account) => {
      unblocked.push(account);
      return unblock;
    },
    standing: async () => ({ ok: false, reason: "network" }),
    recordTerms: async () => ({ ok: false, reason: "network" }),
    recordAiConsent: async () => ({ ok: false, reason: "network" }),
    withdrawAiConsent: async () => ({ ok: false, reason: "network" }),
  };
  return { people, unblocked };
}

describe("the list", () => {
  it("starts loading, and shows nobody blocked as the empty state", async () => {
    const store = createBlocks(() => backend({ ok: true, value: [] }).people);
    expect(blocksView(store.getState())).toEqual({ kind: "loading" });
    await store.getState().load();
    expect(blocksView(store.getState())).toEqual({ kind: "empty" });
  });

  it("lists blocks newest first, each named by its account's short id and the day it was blocked", async () => {
    const at1 = Date.UTC(2026, 10, 2, 12);
    const at2 = Date.UTC(2026, 10, 19, 12);
    const store = createBlocks(
      () =>
        backend({
          ok: true,
          value: [
            { account: A, at: at1 },
            { account: B, at: at2 },
          ],
        }).people,
    );
    await store.getState().load();
    const view = blocksView(store.getState());
    expect(view.kind).toBe("list");
    if (view.kind !== "list") return;
    expect(view.rows.map((row) => row.account)).toEqual([B, A]);
    expect(view.rows[1]).toEqual({ account: A, title: "Account QQQQQQ…QQQE", line: "Blocked Nov 2, 2026", unblockName: "Unblock account QQQQQQ…QQQE" });
  });

  it("says why there is no list: no answer, or no session or device that can ask", async () => {
    const offline = createBlocks(() => backend({ ok: false, reason: "network" }).people);
    await offline.getState().load();
    expect(blocksView(offline.getState())).toEqual({ kind: "problem", problem: "offline" });
    const nobody = createBlocks(() => undefined);
    await nobody.getState().load();
    expect(blocksView(nobody.getState())).toEqual({ kind: "problem", problem: "unavailable" });
    const signedOut = createBlocks(() => backend({ ok: false, reason: "signed_out" }).people);
    await signedOut.getState().load();
    expect(blocksView(signedOut.getState())).toEqual({ kind: "problem", problem: "unavailable" });
  });

  it("says the list is on the phone in a browser logged in through one, which can never ask", async () => {
    const companion = createBlocks(() => undefined, { companion: true });
    await companion.getState().load();
    expect(blocksView(companion.getState())).toEqual({ kind: "problem", problem: "on-phone" });
    expect(await companion.getState().unblock(A)).toBe(false);
  });

  it("keeps a list it read through a read that fails", async () => {
    let answer: PeopleAnswer<readonly Block[]> = { ok: true, value: [{ account: A, at: 1 }] };
    const people = { ...backend(answer).people, listBlocks: async () => answer };
    const store = createBlocks(() => people);
    await store.getState().load();
    answer = { ok: false, reason: "network" };
    await store.getState().load();
    expect(blocksView(store.getState()).kind).toBe("list");
  });
});

describe("Unblock", () => {
  it("removes the row once the backend took it, and leaves the empty state when it was the last", async () => {
    const stand = backend({ ok: true, value: [{ account: A, at: 1 }] });
    const store = createBlocks(() => stand.people);
    await store.getState().load();
    const pending = store.getState().unblock(A);
    expect(store.getState().unblocking).toBe(A);
    expect(await pending).toBe(true);
    expect(stand.unblocked).toEqual([A]);
    expect(store.getState().unblocking).toBeUndefined();
    expect(blocksView(store.getState())).toEqual({ kind: "empty" });
  });

  it("keeps the row and marks it when the backend refused or didn't answer", async () => {
    const stand = backend({ ok: true, value: [{ account: A, at: 1 }] }, { ok: false, reason: "network" });
    const store = createBlocks(() => stand.people);
    await store.getState().load();
    expect(await store.getState().unblock(A)).toBe(false);
    expect(store.getState().unblockFailed).toBe(A);
    expect(store.getState().blocks).toEqual([{ account: A, at: 1 }]);
  });

  it("takes one unblock at a time", async () => {
    const stand = backend({
      ok: true,
      value: [
        { account: A, at: 1 },
        { account: B, at: 2 },
      ],
    });
    const store = createBlocks(() => stand.people);
    await store.getState().load();
    const first = store.getState().unblock(A);
    expect(await store.getState().unblock(B)).toBe(false);
    await first;
    expect(stand.unblocked).toEqual([A]);
  });
});

describe("a row's words", () => {
  it("shortens an account id to its start and end, and leaves a short one whole", () => {
    expect(shortAccount(A)).toBe("QQQQQQ…QQQE");
    expect(shortAccount("abc")).toBe("abc");
    expect(blockRow({ account: B, at: Date.UTC(2026, 0, 5, 12) }).line).toBe("Blocked Jan 5, 2026");
  });
});
