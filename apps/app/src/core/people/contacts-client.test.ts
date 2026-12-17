// The contacts client (client protocol, rules 1112 and 1113): a list read page by page through `contacts_get` with `after` the last account
// held, reads one at a time; a change under a request id of its own, answered by the result with that id; and every ask answered, with
// `not_spoken` where the connection doesn't speak `contacts`, `closed` when it goes, and `no_answer` when nothing came in time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANSWER_WAIT_MS, CONTACTS_PAGE, ContactsClient } from "./contacts-client.ts";
import { accountOf, FakeSylo, flush } from "./test-contacts.ts";

const live: ContactsClient[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  for (const client of live.splice(0)) {
    client.dispose();
  }
  vi.useRealTimers();
});

function clientOf(sylo: FakeSylo): ContactsClient {
  const made = new ContactsClient(sylo);
  live.push(made);
  return made;
}

describe("reading a list", () => {
  it("goes page by page, each after the last account of the one before, until no more", async () => {
    const sylo = new FakeSylo();
    for (let i = 1; i <= 450; i += 1) {
      sylo.contacts.set(accountOf(i % 250), "cGlu");
      sylo.blocked.add(accountOf(i % 250));
    }
    const read = await clientOf(sylo).list("contacts");
    expect(read.ok && read.entries.length).toBe(250);
    expect(sylo.gets).toEqual([{ list: "contacts" }, { list: "contacts", after: read.ok ? read.entries[CONTACTS_PAGE - 1]?.account : "" }]);
    expect(read.ok && read.entries[0]).toEqual({ account: accountOf(0), state: "ok", pin: "cGlu" });
  });

  it("two reads at once go one after the other, so each page is its own read's", async () => {
    const sylo = new FakeSylo();
    sylo.contacts.set(accountOf(1), "cGlu");
    sylo.blocked.add(accountOf(2));
    sylo.blocked.add(accountOf(3));
    const reader = clientOf(sylo);
    const [contacts, blocked] = await Promise.all([reader.list("contacts"), reader.list("blocked")]);
    expect(contacts).toEqual({ ok: true, entries: [{ account: accountOf(1), state: "ok", pin: "cGlu" }] });
    expect(blocked).toEqual({ ok: true, entries: [{ account: accountOf(2) }, { account: accountOf(3) }] });
  });

  it("a connection that doesn't speak contacts is asked nothing", async () => {
    const sylo = new FakeSylo();
    sylo.takesContacts = false;
    expect(await clientOf(sylo).list("contacts")).toEqual({ ok: false, code: "not_spoken" });
    expect(sylo.gets).toEqual([]);
  });

  it("a page that never comes ends the read no_answer; a connection that goes ends it closed", async () => {
    const sylo = new FakeSylo();
    sylo.silent = true;
    const reader = clientOf(sylo);
    const waiting = reader.list("contacts");
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    expect(await waiting).toEqual({ ok: false, code: "no_answer" });
    const cut = reader.list("muted");
    await flush();
    sylo.disconnect();
    expect(await cut).toEqual({ ok: false, code: "closed" });
  });
});

describe("changing a list", () => {
  it("sends contacts_set under a new request id and hears the answer with that id", async () => {
    const sylo = new FakeSylo();
    const changer = clientOf(sylo);
    const [first, second] = await Promise.all([
      changer.set({ list: "blocked", op: "add", account: accountOf(1) }),
      changer.set({ list: "contacts", op: "add", account: accountOf(2), pin: "cGlu" }),
    ]);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(sylo.sets.map((each) => each.requestId)).toHaveLength(2);
    expect(new Set(sylo.sets.map((each) => each.requestId)).size).toBe(2);
    expect(sylo.blocked.has(accountOf(1))).toBe(true);
    expect(sylo.contacts.get(accountOf(2))).toBe("cGlu");
  });

  it("a refusal comes back with the server's code and the core's detail", async () => {
    const sylo = new FakeSylo();
    sylo.refuse = () => "stale_pin";
    expect(await clientOf(sylo).set({ list: "contacts", op: "add", account: accountOf(2), pin: "cGlu" })).toEqual({
      ok: false,
      code: "invalid_pin",
      detail: "stale_pin",
    });
  });

  it("not_spoken, no_answer and closed: a caller always hears back", async () => {
    const sylo = new FakeSylo();
    const changer = clientOf(sylo);
    sylo.takesContacts = false;
    expect(await changer.set({ list: "blocked", op: "add", account: accountOf(1) })).toEqual({ ok: false, code: "not_spoken" });
    sylo.takesContacts = true;
    sylo.silent = true;
    const lost = changer.set({ list: "blocked", op: "add", account: accountOf(1) });
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    expect(await lost).toEqual({ ok: false, code: "no_answer" });
    const cut = changer.set({ list: "blocked", op: "remove", account: accountOf(1) });
    sylo.disconnect();
    expect(await cut).toEqual({ ok: false, code: "closed" });
  });
});
