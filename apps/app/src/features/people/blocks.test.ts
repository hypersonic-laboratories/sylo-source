// Blocked people: the page's store and view over a stand-in people backend. Empty for everyone in this version; Unblock waits for the backend,
// and a refused one keeps the row.
import { describe, expect, it } from "vitest";
import type { Block, PeopleAnswer, PeopleBackend } from "@/core/people/backend";
import { blockRow, blocksView, createBlocks } from "./blocks";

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
    expect(view.rows[1]).toEqual({
      account: A,
      title: "Someone you blocked",
      line: "Blocked Nov 2, 2026",
      unblockName: "Unblock someone you blocked on Nov 2, 2026",
    });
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
  it("never shows an account id: someone with no name kept is someone you blocked", () => {
    const { account: _kept, ...shown } = blockRow({ account: A, at: 1 });
    expect(JSON.stringify(shown)).not.toContain("QQQ");
    expect(blockRow({ account: A, at: 1 }).title).toBe("Someone you blocked");
    expect(blockRow({ account: B, at: Date.UTC(2026, 0, 5, 12) }).line).toBe("Blocked Jan 5, 2026");
  });
});

describe("names kept for blocked contacts", () => {
  it("names a row by the card it last showed, and forgets that name once the person is unblocked", async () => {
    const at = Date.UTC(2026, 11, 16, 12);
    const forgot: string[] = [];
    const links = {
      blockedNames: async () => new Map([[A, { name: "Sam", creature: "fox" }]]),
      forgetBlockedName: async (account: string) => {
        forgot.push(account);
        return { ok: true as const };
      },
    };
    const { people } = backend({
      ok: true,
      value: [
        { account: A, at },
        { account: B, at: at - 1 },
      ],
    });
    const store = createBlocks(() => people, { links: () => links });
    await store.getState().load();
    const view = blocksView(store.getState());
    expect(view.kind === "list" ? view.rows.map((row) => [row.title, row.unblockName, row.creature]) : []).toEqual([
      ["Sam", "Unblock Sam", "fox"],
      ["Someone you blocked", "Unblock someone you blocked on Dec 16, 2026", undefined],
    ]);
    expect(await store.getState().unblock(A)).toBe(true);
    await Promise.resolve();
    expect(forgot).toEqual([A]);
  });

  it("keeps the name when the unblock didn't go through", async () => {
    const forgot: string[] = [];
    const links = {
      blockedNames: async () => new Map([[A, { name: "Sam", creature: "fox" }]]),
      forgetBlockedName: async (account: string) => {
        forgot.push(account);
        return { ok: true as const };
      },
    };
    const { people } = backend({ ok: true, value: [{ account: A, at: 1 }] }, { ok: false, reason: "network" });
    const store = createBlocks(() => people, { links: () => links });
    await store.getState().load();
    expect(await store.getState().unblock(A)).toBe(false);
    expect(forgot).toEqual([]);
    expect(blockRow({ account: A, at: 1 }, { name: "", creature: "fox" }).title).toBe("Someone you blocked");
  });
});

describe("names kept for people no longer blocked", () => {
  it("are let go when the list is read, so an Unblock whose forgetting didn't finish is finished then", async () => {
    const forgot: string[] = [];
    const links = {
      blockedNames: async () =>
        new Map([
          [A, { name: "Sam", creature: "fox" }],
          [B, { name: "Kim", creature: "owl" }],
        ]),
      forgetBlockedName: async (account: string) => {
        forgot.push(account);
        return { ok: true as const };
      },
    };
    const { people } = backend({ ok: true, value: [{ account: A, at: 1 }] });
    const store = createBlocks(() => people, { links: () => links });
    await store.getState().load();
    await Promise.resolve();
    expect(forgot).toEqual([B]);
  });
});
