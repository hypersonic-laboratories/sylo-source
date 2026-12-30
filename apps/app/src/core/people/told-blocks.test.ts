// A block or an unblock tells the person's Sylo once the backend took it (client protocol, rule 1113): `contacts_set` on `blocked`, `add`
// with a block and `remove` with an unblock; nothing when the backend refused; and the act's answer is the backend's, whatever the Sylo says
// or whether it can be told at all (it reads the backend's list at its next activation, the people spec, rule 45).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PeopleBackend } from "./backend.ts";
import { ContactsClient } from "./contacts-client.ts";
import { accountOf, FakeSylo, flush } from "./test-contacts.ts";
import { blocksTellSylo } from "./told-blocks.ts";

const live: ContactsClient[] = [];
afterEach(() => {
  for (const client of live.splice(0)) {
    client.dispose();
  }
});

/** A backend that answers each block and unblock as `ok` says, and counts them. */
function backend(ok = true): PeopleBackend & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listBlocks: vi.fn(async () => ({ ok: true as const, value: [] })),
    block: async (account: string) => {
      calls.push(`block ${account}`);
      return ok ? { ok: true, value: { account, at: 1 } } : { ok: false, reason: "network" };
    },
    unblock: async (account: string) => {
      calls.push(`unblock ${account}`);
      return ok ? { ok: true, value: null } : { ok: false, reason: "network" };
    },
    standing: vi.fn(),
    recordTerms: vi.fn(),
    recordAiConsent: vi.fn(),
    withdrawAiConsent: vi.fn(),
  } as unknown as PeopleBackend & { readonly calls: string[] };
}

function told(sylo: FakeSylo, people: PeopleBackend): PeopleBackend {
  const client = new ContactsClient(sylo);
  live.push(client);
  return blocksTellSylo(people, () => client);
}

describe("a block and an unblock", () => {
  it("each tell the Sylo once the backend took it", async () => {
    const sylo = new FakeSylo();
    const raw = backend();
    const people = told(sylo, raw);
    expect(await people.block(accountOf(5))).toEqual({ ok: true, value: { account: accountOf(5), at: 1 } });
    await flush();
    expect(sylo.blocked.has(accountOf(5))).toBe(true);
    expect(await people.unblock(accountOf(5))).toEqual({ ok: true, value: null });
    await flush();
    expect(sylo.blocked.has(accountOf(5))).toBe(false);
    expect(sylo.sets.map(({ list, op, account }) => ({ list, op, account }))).toEqual([
      { list: "blocked", op: "add", account: accountOf(5) },
      { list: "blocked", op: "remove", account: accountOf(5) },
    ]);
    expect(raw.calls).toEqual([`block ${accountOf(5)}`, `unblock ${accountOf(5)}`]);
  });

  it("each nudge the account's own object once the backend took it, and never when it refused (the chats spec, rule 25)", async () => {
    const sylo = new FakeSylo();
    const client = new ContactsClient(sylo);
    live.push(client);
    const nudge = vi.fn();
    const people = blocksTellSylo(backend(), () => client, nudge);
    await people.block(accountOf(5));
    expect(nudge).toHaveBeenCalledTimes(1);
    await people.unblock(accountOf(5));
    expect(nudge).toHaveBeenCalledTimes(2);
    // a Sylo that can't be told is nudged all the same: that is when it matters
    expect((await blocksTellSylo(backend(), () => undefined, nudge).block(accountOf(6))).ok).toBe(true);
    expect(nudge).toHaveBeenCalledTimes(3);
    const refused = blocksTellSylo(backend(false), () => client, nudge);
    await refused.block(accountOf(7));
    await refused.unblock(accountOf(7));
    expect(nudge).toHaveBeenCalledTimes(3);
  });

  it("the backend refused: the Sylo is told nothing", async () => {
    const sylo = new FakeSylo();
    const people = told(sylo, backend(false));
    expect((await people.block(accountOf(5))).ok).toBe(false);
    expect((await people.unblock(accountOf(5))).ok).toBe(false);
    await flush();
    expect(sylo.sets).toEqual([]);
  });

  it("a Sylo that can't be told, or doesn't answer, never fails the act, and the act never waits for it", async () => {
    const sylo = new FakeSylo();
    sylo.takesContacts = false;
    expect((await told(sylo, backend()).unblock(accountOf(5))).ok).toBe(true);
    const silent = new FakeSylo();
    silent.silent = true;
    expect((await told(silent, backend()).block(accountOf(6))).ok).toBe(true);
    expect(silent.sets).toHaveLength(1);
    expect((await blocksTellSylo(backend(), () => undefined).block(accountOf(7))).ok).toBe(true);
  });

  it("everything else is the backend's as it was", async () => {
    const raw = backend();
    const people = told(new FakeSylo(), raw);
    await people.listBlocks();
    expect(raw.listBlocks).toHaveBeenCalledOnce();
  });
});
