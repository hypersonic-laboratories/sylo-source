// Two people's real objects and the real object of their chat together (docs/specs/chats/v1.md), over the edge's own Worker: who gets a pass and each refusal of
// rule 6, a message with its bell, its row and its alert, a device locked out, a Sylo that moves home and back, and an account that is deleted. What one own object
// decides in every order of things is in ./own-chats.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHATS_GROUP_KIND, CHATS_KINDS_QUERY, type OwnChatRefusal, ownChatRefusals } from "@sylo/protocol/chat";
import { PING_WIRE } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTunnel, type Runtime } from "../home/test-home.ts";
import type { EdgeEnv } from "../main.ts";
import { SyloBackend } from "../sylo-backend.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { PeerPerson } from "../test-peers.ts";
import { asked, modes, nextRequest, online } from "../test-two-people.ts";
import { OwnChats } from "./own-chats.ts";
import { OWN_CHAT_KEY_PREFIX } from "./own-store.ts";
import { type Answer, atNoon, b64u, eventually, expectTaken, later, random } from "./test-chat.ts";
import { GroupChat, type GroupPass } from "./test-group.ts";
import { type Friend, type Friends, friends, linked, talking } from "./test-own-world.ts";

const FLOW_MS = 60_000;
const world = globalThis as { chatWorld?: { readonly real: boolean } | undefined };

beforeEach(() => {
  atNoon();
  // Each chat's object asks and tells the two people's real objects, not the tests' stand-in for them.
  world.chatWorld = { real: true };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  world.chatWorld = undefined;
});

function expectNo(answer: Answer, code: OwnChatRefusal, detail?: string): void {
  expect([answer.status, answer.body]).toEqual([ownChatRefusals[code], detail === undefined ? { error: code } : { error: code, detail }]);
}

/**
 * The person's second device stands in for a web entry of their newest head, good until `until`: a web entry's key is a passkey's, which no test can sign, so the
 * object is told which device is one. Its id, in base64url.
 */
function asWebDevice(friend: Friend, until: number): string {
  const web = b64u(friend.person.other.info().id);
  const { fullDevice } = SyloKeys.prototype;
  vi.spyOn(SyloKeys.prototype, "fullDevice").mockImplementation(function (this: SyloKeys, device: Uint8Array) {
    return b64u(device) !== web && fullDevice.call(this, device);
  });
  vi.spyOn(SyloKeys.prototype, "webEntry").mockImplementation((device: Uint8Array) => (b64u(device) === web ? { until } : undefined));
  return web;
}

/** Runs the alarm of a person's object when one is due by then, as the platform would. */
async function alarm(friend: Friend, ms: number): Promise<void> {
  later(ms);
  await runInDurableObject(friend.stub, (sylo) => sylo.alarm());
}

/** What the own object asked the backend to notify of, for this person. */
const alertsOf = ({ backend }: Friends, friend: Friend): readonly unknown[] =>
  backend.notified.filter(({ account }) => account === friend.id).map(({ body }) => body);

describe("who gets a pass (rule 6)", { timeout: FLOW_MS }, () => {
  it("is a full device of the person's, by a proof over exactly the request, for a contact", async () => {
    const { a, b, chat } = await friends();
    const pass = await a.pass(b);
    expect(pass.can).toBe("send");
    expect((await chat.get(pass, "messages")).status).toBe(200);
    // The second device too, and the chat knows it by its own pass.
    expect((await a.pass(b, a.person.other)).can).toBe("send");
  });

  it("is nobody without a proof that passes: none, another request's, another account's, one too old, one used before, a removed device's", async () => {
    const { a, b } = await friends();
    const target = `/chats/${a.id}/pass`;
    const body = JSON.stringify({ with: b.id });
    const ask = (proof: string | null) => a.ask("POST", "pass", { with: b.id }, { proof });
    expectNo(await ask(null), "unauthenticated");
    expectNo(await ask("no proof!"), "unauthenticated");
    expectNo(await ask(b64u(random(80))), "unauthenticated", (await ask(b64u(random(80)))).body.detail);
    expectNo(await ask(a.proof("POST", target, body, { target: `/chats/${a.id}/set` })), "unauthenticated", "wrong_request");
    expectNo(await ask(a.proof("POST", target, body, { body: JSON.stringify({ with: a.id }) })), "unauthenticated", "wrong_request");
    expect((await ask(b.proof("POST", target, body))).status).toBe(401);
    expectNo(await ask(a.proof("POST", target, body, { at: Date.now() - 60_001 })), "unauthenticated", "stale_request");
    expect((await ask(a.proof("POST", target, body, { at: Date.now() + 60_001 }))).status).toBe(401);
    const once = a.proof("POST", target, body);
    expectTaken(await ask(once));
    expectNo(await ask(once), "unauthenticated", "replayed_request");
    const gone = a.proof("POST", target, body, { by: a.person.other });
    a.person.remove(a.person.other);
    // The object pins the head that removed it with the next proof that names it.
    expectTaken(await ask(a.proof("POST", target, body)));
    expect((await ask(gone)).status).toBe(401);
  });

  it("is a web device the newest head lists, before its `until`, on each of these routes, as a full device is (from 1.7)", async () => {
    const { a, b, chat } = await friends();
    await a.pass(b);
    const until = Date.now() + 300_000;
    const browser = a.person.other;
    asWebDevice(a, until);
    const pass = await a.pass(b, browser);
    expect(pass.can).toBe("send");
    expect((await chat.get(pass, "messages")).status).toBe(200);
    const by = { by: browser };
    expect((await a.ask("GET", "list", undefined, by)).status).toBe(200);
    expectTaken(await a.ask("POST", "set", { chat: chat.chat, muted: true }, by));
    // No route gives `full_device_required` from 1.7 (rule 25), though a web device blocks and removes nobody, and has nothing to nudge for.
    expectTaken(await a.ask("POST", "set", { fresh: true }, by));
    expect((await a.fetch("GET", "live", undefined, { ...by, headers: { upgrade: "websocket" } })).status).toBe(101);
  });

  it("is no web device past its entry's `until`, or once its retire is recorded, on any of these routes", async () => {
    const { a, b, chat } = await friends();
    await a.pass(b);
    const browser = a.person.other;
    const by = { by: browser };
    const refusedEverywhere = async () => {
      expectNo(await a.ask("POST", "pass", { with: b.id }, by), "unauthenticated", "unknown_key");
      expectNo(await a.ask("GET", "list", undefined, by), "unauthenticated", "unknown_key");
      expectNo(await a.ask("POST", "set", { chat: chat.chat, muted: true }, by), "unauthenticated", "unknown_key");
      expectNo(await a.ask("POST", "set", { fresh: true }, by), "unauthenticated", "unknown_key");
      expectNo(await a.ask("GET", "live", undefined, { ...by, headers: { upgrade: "websocket" } }), "unauthenticated", "unknown_key");
    };
    const web = asWebDevice(a, Date.now());
    await refusedEverywhere();
    vi.restoreAllMocks();
    asWebDevice(a, Date.now() + 300_000);
    expect((await a.pass(b, browser)).can).toBe("send");
    await runInDurableObject(a.stub, (_sylo, { storage }) => {
      storage.sql.exec("INSERT INTO cancel_records (names, target) VALUES ('device', ?)", web);
    });
    await refusedEverywhere();
    // The person's full device goes on.
    expect((await a.pass(b)).can).toBe("send");
  });

  it("asks 600 times in an hour at most, and nobody else uses that up", async () => {
    const { a, b } = await friends();
    await a.pass(b);
    await runInDurableObject(a.stub, (_sylo, { storage }) => {
      storage.sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 598) INSERT INTO own_chat_asks (at) SELECT ? FROM n",
        Date.now(),
      );
    });
    for (let ask = 0; ask < 5; ask += 1) {
      expect((await a.ask("POST", "pass", { with: b.id }, { proof: b.proof("POST", `/chats/${a.id}/pass`, "") })).status).toBe(401);
    }
    await a.pass(b);
    const refused = await a.ask("POST", "pass", { with: b.id });
    expectNo(refused, "rate_limited");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3500);
  });

  it("asks from a source within the edge's limit, counted apart from a home's tunnel", async () => {
    const { a, b } = await friends();
    const keys: string[] = [];
    const limiter = (success: boolean) => ({
      limit: ({ key }: { readonly key: string }) => {
        keys.push(key);
        return Promise.resolve({ success });
      },
    });
    const refused = await a.ask("POST", "pass", { with: b.id }, { env: { HOME_LIMIT: limiter(false) } });
    expectNo(refused, "rate_limited");
    expect(refused.headers.get("retry-after")).not.toBeNull();
    expectTaken(await a.ask("POST", "pass", { with: b.id }, { env: { HOME_LIMIT: limiter(true) } }));
    expect(keys.every((key) => /^chats:[0-9a-f]{64}$/.test(key))).toBe(true);
  });

  it("names an account that isn't the person's own, and one they are linked to", async () => {
    const all = await friends();
    const { a, b } = all;
    expectNo(await a.ask("POST", "pass", { with: a.id }), "invalid_request");
    for (const body of [{ with: "short" }, {}, { with: b.id, more: 1 }, [b.id]]) {
      expectNo(await a.ask("POST", "pass", body), "invalid_request");
    }
    expectNo(await a.ask("POST", "pass", { with: b64u(random(32)) }), "no_contact");
    linked(all, false);
    later(600_001);
    expectNo(await a.ask("POST", "pass", { with: b.id }), "no_contact");
  });

  it("is nobody anywhere but on local and staging, and nobody who sends a credential", async () => {
    const { a, b } = await friends();
    for (const deployment of ["production", "standalone", "somewhere"]) {
      expectNo(await a.ask("POST", "pass", { with: b.id }, { env: { SYLO_ENV: deployment } }), "not_available");
    }
    expectNo(await a.ask("POST", "pass", { with: b.id }, { headers: { authorization: "Bearer x" } }), "credential_sent");
    expectNo(await a.ask("GET", "list", undefined, { headers: { cookie: "a=b" } }), "credential_sent");
    expectNo(await a.ask("GET", "pass"), "not_found");
    expectNo(await a.ask("GET", "else"), "not_found");
    expectNo(await a.ask("POST", "pass", { with: "x".repeat(1100) }), "too_large");
    expectNo(await a.ask("GET", "list?after=x"), "invalid_request");
    expectNo(await a.ask("GET", "list?before=x"), "invalid_request");
    expectNo(await a.ask("GET", "live"), "invalid_request");
    expectNo(await a.ask("POST", "set", { chat: `d.${b64u(random(32))}`, hidden: true }), "not_found");
  });
});

describe("two people write to each other", { timeout: FLOW_MS }, () => {
  it("each message moves both lists, rings the other's phone once with the alert its sender sealed, and is read on every device", async () => {
    const all = await talking();
    const { a, b, chat, passes } = all;
    await eventually(async () => expect(await b.row(a)).toMatchObject({ chat: chat.chat, newest: { seq: 1, mine: false }, unread: 1, hidden: false }));
    await eventually(async () => expect(await a.row(b)).toMatchObject({ chat: chat.chat, newest: { seq: 1, mine: true }, unread: 0, hidden: false }));
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(1));
    expect(alertsOf(all, b)).toEqual([{ kind: "chat", alert: expect.stringMatching(/^[A-Za-z0-9_-]+$/) }]);
    expect(alertsOf(all, a)).toEqual([]);
    const tablet = await b.live(b.person.other);
    expect((await b.ask("POST", "set", { chat: chat.chat, read: 1, count: 1 })).body).toMatchObject({ row: { read: 1, unread: 0 } });
    await eventually(() => expect(tablet.rows.at(-1)).toMatchObject({ read: 1, unread: 0 }));
    tablet.socket.send(PING_WIRE);
    await eventually(() => expect(tablet.pongs()).toBe(1));
    expectTaken(await chat.say(passes.b, b.phone));
    await eventually(async () => expect(await a.row(b)).toMatchObject({ newest: { seq: 2, mine: false }, unread: 1 }));
    await eventually(() => expect(tablet.rows.at(-1)).toMatchObject({ newest: { seq: 2, mine: true } }));
    tablet.socket.send("else");
    await eventually(() => expect(tablet.closed()).toBe(1008));
  });

  it("nobody's phone rings for a chat they have open, and it does once the device was quiet for a minute", async () => {
    const all = await talking();
    const { b, chat, passes } = all;
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(1));
    await chat.live(passes.b);
    later(6000);
    expectTaken(await chat.say(passes.a, all.a.phone));
    await eventually(async () => expect(await b.row(all.a)).toMatchObject({ newest: { seq: 2 } }));
    expect(alertsOf(all, b)).toHaveLength(1);
    later(61_000);
    expectTaken(await chat.say(passes.a, all.a.phone));
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(2));
  });

  it("one who removes or blocks the other isn't told of by anything the other sees", async () => {
    const all = await talking();
    const { a, b, backend, chat, passes } = all;
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(1));
    const plain = await chat.say(passes.a, a.phone);
    backend.peopleSelf.set(b.id, { ...backend.peopleSelf.get(b.id), blocks: [a.id], contacts: [] });
    later(600_001);
    const [again, theirs] = [await a.pass(b), await b.pass(a)];
    expect([again.can, theirs.can]).toEqual(["send", "read"]);
    const blocked = await chat.say(again, a.phone);
    expect([blocked.status, Object.keys(blocked.body)]).toEqual([plain.status, Object.keys(plain.body)]);
    expect((await chat.say(theirs, b.phone)).body.error).toBe("read_only");
    later(6000);
    await eventually(async () => expect((await b.rows())[0]).toMatchObject({ hidden: true }));
    expect(alertsOf(all, b).length).toBeLessThanOrEqual(2);
  });

  it("a block the backend took and a full device's nudge told of leaves the blocked person's next message unrung (rule 25)", async () => {
    const all = await talking();
    const { a, b, backend, chat, passes } = all;
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(1));
    // Blocked on a phone that couldn't tell the computer: only the backend knows, and its answer at b's object is a moment old.
    backend.peopleSelf.set(b.id, { ...backend.peopleSelf.get(b.id), blocks: [a.id], contacts: [] });
    later(10_001);
    const asks = backend.selfAsked.get(b.id) ?? 0;
    expect((await b.ask("POST", "set", { fresh: true })).body).toEqual({});
    await eventually(() => expect(backend.selfAsked.get(b.id)).toBe(asks + 1));
    await eventually(async () => expect((await b.rows())[0]).toMatchObject({ hidden: true }));
    expectTaken(await chat.say(passes.a, a.phone));
    later(6000);
    await eventually(async () => expect((await b.rows())[0]).toMatchObject({ newest: { seq: 2 } }));
    expect(alertsOf(all, b)).toHaveLength(1);
    expect(backend.selfAsked.get(b.id)).toBe(asks + 1);
  });

  it("a chat a contact opens first is in the other's list from its first ask, and shown once it has a message", async () => {
    const { a, b, chat } = await friends();
    await a.pass(b);
    await eventually(async () => expect(await b.row(a)).toMatchObject({ chat: chat.chat, newest: null, hidden: false }));
  });
});

describe("a device that is removed (rule 8)", { timeout: FLOW_MS }, () => {
  it("loses its pass, its chat's socket and the list's socket, and keeps nothing it had", async () => {
    const { a, b, chat } = await talking();
    const theirs = await a.pass(b, a.person.other);
    const [socket, list] = [await chat.live(theirs), await a.live(a.person.other)];
    a.person.remove(a.person.other);
    // The object hears of the head with the next proof that names it, as with any frame that does.
    await a.rows();
    await eventually(async () => expect((await chat.get(theirs, "messages")).body.error).toBe("no_pass"));
    await eventually(() => expect([socket.closed(), list.closed()]).toEqual([4001, 4001]));
    expect((await a.ask("GET", "list", undefined, { by: a.person.other })).status).toBe(401);
  });
});

describe("a browser that leaves (rule 8, from 1.7)", { timeout: FLOW_MS }, () => {
  /** The browser's retire, as the edge's cancel route hands it to the person's object: the statement is a passkey device's, which no test signs, so its check is told. */
  const retire = (friend: Friend, web: string) => {
    vi.spyOn(SyloKeys.prototype, "takeCancel").mockReturnValue({ ok: true, names: "device", target: web });
    return runInDurableObject(friend.stub, (sylo) => sylo.edgeCancel({ cancel: random(64) }));
  };

  it("has a pass that ends at its entry's `until`, where that comes before the 600000 ms", async () => {
    const { a, b, chat } = await friends();
    await a.pass(b);
    const until = Date.now() + 120_000;
    asWebDevice(a, until);
    const given = await a.ask("POST", "pass", { with: b.id }, { by: a.person.other });
    expect(given.body).toMatchObject({ can: "send", until });
    const pass = await a.pass(b, a.person.other);
    expect((await chat.get(pass, "messages")).status).toBe(200);
    later(120_001);
    expect((await chat.get(pass, "messages")).body.error).toBe("no_pass");
  });

  it("loses its pass, its chat's socket and the list's socket at once when its retire is recorded, and the full device keeps its own", async () => {
    const { a, b, chat } = await talking();
    const web = asWebDevice(a, Date.now() + 86_400_000);
    const [mine, theirs] = [await a.pass(b), await a.pass(b, a.person.other)];
    const [socket, list] = [await chat.live(theirs), await a.live(a.person.other)];
    expect(await retire(a, web)).toMatchObject({ cancel: "recorded" });
    await eventually(async () => expect((await chat.get(theirs, "messages")).body.error).toBe("no_pass"));
    await eventually(() => expect([socket.closed(), list.closed()]).toEqual([4001, 4001]));
    expectNo(await a.ask("GET", "list", undefined, { by: a.person.other }), "unauthenticated", "unknown_key");
    expect((await chat.get(mine, "messages")).status).toBe(200);
  });

  it("loses its pass once the retire is recorded, before the backend has heard of it", async () => {
    const { a, b, chat } = await friends();
    await a.pass(b);
    const web = asWebDevice(a, Date.now() + 86_400_000);
    const theirs = await a.pass(b, a.person.other);
    const [ended, posted] = [vi.spyOn(OwnChats.prototype, "retired"), vi.spyOn(SyloBackend.prototype, "postCancel")];
    expect(await retire(a, web)).toMatchObject({ cancel: "recorded" });
    // Its passes were ended before the backend was asked to take the statement, not a round trip after.
    expect(ended).toHaveBeenCalledTimes(1);
    expect(posted).toHaveBeenCalledTimes(1);
    expect(ended.mock.invocationCallOrder[0]).toBeLessThan(posted.mock.invocationCallOrder[0] ?? 0);
    await eventually(async () => expect((await chat.get(theirs, "messages")).body.error).toBe("no_pass"));
  });

  it("loses its pass at once at a relay too, which records the retire as the cloud's object does", async () => {
    const { a, b, chat } = await talking();
    await movedHomeAndOff(a);
    const web = asWebDevice(a, Date.now() + 86_400_000);
    let theirs: Awaited<ReturnType<Friend["pass"]>> | undefined;
    await eventually(async () => {
      theirs = await a.pass(b, a.person.other);
    });
    if (theirs === undefined) {
      throw new Error("no pass");
    }
    const pass = theirs;
    expect((await chat.get(pass, "messages")).status).toBe(200);
    expect(await retire(a, web)).toMatchObject({ cancel: "recorded" });
    expect(await runInDurableObject(a.stub, (_sylo, { storage }) => storage.sql.exec("SELECT names, target FROM cancel_records").toArray())).toEqual([
      { names: "device", target: web },
    ]);
    await eventually(async () => expect((await chat.get(pass, "messages")).body.error).toBe("no_pass"));
    expectNo(await a.ask("POST", "pass", { with: b.id }, { by: a.person.other }), "unauthenticated", "unknown_key");
  });
});

describe("the lists a device keeps with its Sylo (the people spec, rule 34)", { timeout: FLOW_MS }, () => {
  /** A device of `friend`'s that changes their lists as the app does (the client protocol, rule 1113). */
  async function lists(friend: Friend): Promise<(list: "contacts" | "blocked" | "muted", op: "add" | "remove", other: Friend) => Promise<void>> {
    const { device } = await online(await PeerPerson.of(friend.person));
    return async (list, op, other) => {
      const frame = { type: "contacts_set", requestId: nextRequest(), list, op, account: other.id } as const;
      expect(await asked(device, frame, "contacts_result")).toMatchObject({ ok: true });
    };
  }

  it("end a pass at once with a contact who is removed, and the chat leaves the list", async () => {
    const { a, b, chat, passes } = await talking();
    const socket = await chat.live(passes.a);
    const change = await lists(a);
    await change("contacts", "remove", b);
    await eventually(async () => expect((await chat.get(passes.a, "messages")).body.error).toBe("no_pass"));
    await eventually(() => expect(socket.closed()).toBe(4001));
    expect(await a.row(b)).toMatchObject({ hidden: true });
    const reads = await a.pass(b);
    expect(reads.can).toBe("read");
    expect((await chat.get(reads, "messages")).status).toBe(200);
    // Nothing of it shows on the other's side.
    expect(await b.row(a)).toMatchObject({ hidden: false, gone: false });
    expect((await b.pass(a)).can).toBe("send");
  });

  it("end it with a block too, and the chat comes back once the two linked again after it was lifted", async () => {
    const all = await talking();
    const { a, b, chat, passes } = all;
    const change = await lists(a);
    await change("blocked", "add", b);
    await eventually(async () => expect((await chat.get(passes.a, "messages")).body.error).toBe("no_pass"));
    expect(await a.row(b)).toMatchObject({ hidden: true });
    expect((await a.pass(b)).can).toBe("read");
    // Lifting it makes no link: that takes the two of them again, and the backend's word of it. Its last answer is from before the block, and names the contact.
    later(1);
    await change("blocked", "remove", b);
    expect((await a.pass(b)).can).toBe("read");
    linked(all, false);
    await alarm(a, 60_001);
    expect(await a.row(b)).toMatchObject({ hidden: true });
    linked(all, true);
    later(600_001);
    expect((await a.pass(b)).can).toBe("send");
    expect(await a.row(b)).toMatchObject({ hidden: false });
  });

  it("hold the one mute there is: set in the list of chats or among the contacts, it is the same", async () => {
    const all = await talking();
    const { a, b, chat, passes } = all;
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(1));
    const change = await lists(b);
    const seen = await b.live();
    await change("muted", "add", a);
    expect(await b.row(a)).toMatchObject({ muted: true, hidden: false });
    await eventually(() => expect(seen.rows.at(-1)).toMatchObject({ muted: true }));
    later(6000);
    expectTaken(await chat.say(passes.a, a.phone));
    await eventually(async () => expect(await b.row(a)).toMatchObject({ newest: { seq: 2 }, unread: 2 }));
    expectTaken(await b.ask("POST", "set", { chat: chat.chat, muted: false }));
    const kept = await runInDurableObject(
      b.stub,
      (_sylo, { storage }) => storage.sql.exec("SELECT COUNT(*) AS n FROM peer_lists WHERE list = 'muted'").one().n,
    );
    expect(kept).toBe(0);
    later(6000);
    expectTaken(await chat.say(passes.a, a.phone));
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(2));
  });
});

describe("a Sylo that moves to the person's computer, and back (rule 17)", { timeout: FLOW_MS }, () => {
  it("pauses nothing, whatever mode the object is in: it says so with the head's number, and both go on sending (from 1.6)", async () => {
    const all = await talking();
    const { a, b, chat, passes } = all;
    expect(await a.asked(b, chat.chat)).toMatchObject({ paused: false, head: a.person.chain.last().seq });
    /** Pins `head` as the backend passes it on, and asks at once: the object is still in the mode it was in. */
    const askedAtThePin = (head: Uint8Array) =>
      runInDurableObject(a.stub, async (sylo) => {
        expect(await sylo.edgeCancel({ head })).toMatchObject({ head: "taken" });
        return await sylo.chatAsks({ chat: chat.chat, account: a.id, other: b.id, again: false });
      });
    /**
     * Pins `head` and waits until the object has started again as the other kind, which it does a moment after the pin: no later call of the
     * test is then cut off by that restart, however slow the machine.
     */
    const pinnedAndRestarted = async (head: Uint8Array) => {
      const before = Symbol("the instance before the pin");
      await runInDurableObject(a.stub, (sylo) => Reflect.set(sylo, before, true));
      const answer = await askedAtThePin(head);
      await eventually(async () => expect(await runInDurableObject(a.stub, (sylo) => Reflect.has(sylo, before))).toBe(false));
      return answer;
    };
    const seq = a.person.chain.last().seq + 1;
    expect(await pinnedAndRestarted(a.person.homeOn(a.person.device))).toMatchObject({ paused: false, head: seq });
    await eventually(async () => expect(await a.asked(b, chat.chat)).toMatchObject({ paused: false, head: seq }));
    later(6000);
    expectTaken(await chat.say(passes.b, b.phone));
    // The relay gives a pass that sends, and the move back ends none.
    const sends = await a.pass(b);
    expect(sends.can).toBe("send");
    expectTaken(await chat.say(sends, a.phone));
    expect(await a.row(b)).toMatchObject({ hidden: false, newest: { seq: 3, mine: true } });
    expect(await pinnedAndRestarted(a.person.homeOn(null))).toMatchObject({ paused: false, head: seq + 1 });
    later(6000);
    expectTaken(await chat.say(sends, a.phone));
    expectTaken(await chat.say(passes.b, b.phone));
  });
});

describe("an account that is deleted (rule 26)", { timeout: FLOW_MS }, () => {
  it("is told to its chats before the wipe, and the other person's row says so", async () => {
    const { a, b, backend, chat, passes } = await talking();
    backend.purged(a.person);
    await a.stub.purgeAccount();
    await eventually(async () => expect((await chat.say(passes.b, b.phone)).body.error).toBe("gone"));
    await eventually(async () => expect(await b.row(a)).toMatchObject({ gone: true }));
    expect((await chat.get(passes.a, "messages")).body.error).toBe("no_pass");
    await a.stub.restartAfterPurge().catch(() => undefined);
    // And what is left there answers what a purged account's object answers.
    expect(await a.asked(b, chat.chat)).toEqual({ gone: true });
    expect((await a.ask("GET", "list")).status).toBe(401);
  });
});

describe("what a relay keeps (the home spec, rule 13)", { timeout: FLOW_MS }, () => {
  it("holds the list of chats, and shows it, over the wipe once the computer took the move's tail", async () => {
    const { a, b, chat } = await talking();
    await eventually(async () => expect(await a.row(b)).toMatchObject({ newest: { seq: 1 } }));
    const row = await a.row(b);
    a.person.homeOn(a.person.device);
    let runtime: Runtime | undefined;
    await eventually(async () => {
      // The object restarts on the way, and takes a tunnel once it is a relay.
      await a.rows();
      runtime = await openTunnel(a.person, modes as unknown as EdgeEnv);
    });
    await runtime?.hello(a.person);
    await runtime?.next("relay_welcome");
    // A device looks at the list on the relay before the wipe too, and the move had a tail.
    expect(await a.row(b)).toEqual(row);
    const tail = b64u(random(16));
    await runInDurableObject(a.stub, (_sylo, { storage }) => storage.kv.put("relay.tail", { package: tail }));
    runtime?.send({ type: "move_ack", package: tail });
    await eventually(async () => expect(await runInDurableObject(a.stub, (_sylo, { storage }) => storage.kv.get("relay.tail"))).toBeUndefined());
    expect(await a.row(b)).toEqual(row);
    expectTaken(await a.ask("POST", "set", { chat: chat.chat, muted: true }));
    expect(await a.row(b)).toMatchObject({ muted: true });
    expect((await a.pass(b)).can).toBe("send");
  });
});

/** The person's Sylo moves to their computer, which stays off: no tunnel is opened. Their next request to their own object finds the relay. */
async function movedHomeAndOff(friend: Friend): Promise<void> {
  const before = Symbol("the cloud's instance");
  await runInDurableObject(friend.stub, (sylo) => Reflect.set(sylo, before, true));
  friend.person.homeOn(friend.person.device);
  // The object pins the head the next proof names, and starts again as the relay.
  await eventually(async () => {
    await friend.rows();
    expect(await runInDurableObject(friend.stub, (sylo) => Reflect.has(sylo, before))).toBe(false);
  });
}

describe("a relay with the computer off (the home spec, rule 79)", { timeout: FLOW_MS }, () => {
  it("gives a pass that sends, asks for the chat alert, and takes a block a device nudged it of", async () => {
    const all = await talking();
    const { a, b, backend, chat, passes } = all;
    await movedHomeAndOff(a);
    let sends: Awaited<ReturnType<Friend["pass"]>> | undefined;
    await eventually(async () => {
      sends = await a.pass(b);
    });
    expect(sends?.can).toBe("send");
    if (sends === undefined) {
      throw new Error("no pass");
    }
    expectTaken(await chat.say(sends, a.phone));
    later(6000);
    expectTaken(await chat.say(passes.b, b.phone));
    await eventually(() => expect(alertsOf(all, a)).toHaveLength(1));
    expect(alertsOf(all, a)[0]).toMatchObject({ kind: "chat" });
    // Blocked on a phone that couldn't tell the computer: the backend took it, and the phone nudges the relay.
    backend.peopleSelf.set(a.id, { ...backend.peopleSelf.get(a.id), blocks: [b.id], contacts: [] });
    later(10_000);
    expect((await a.ask("POST", "set", { fresh: true })).status).toBe(200);
    await eventually(async () => expect(await a.row(b)).toMatchObject({ hidden: true }));
    later(6000);
    expectTaken(await chat.say(passes.b, b.phone));
    await eventually(async () => expect(await a.row(b)).toMatchObject({ newest: { seq: 4 } }));
    later(6000);
    expect(alertsOf(all, a)).toHaveLength(1);
  });

  it("lifts a pause it set under 1.54 when a chat that refused a message for it asks again, whatever number the chat holds", async () => {
    const { a, b, chat, passes } = await talking();
    await movedHomeAndOff(a);
    // What the relay of 1.54 kept of the pause, and what the chat was told of it, by a number higher than any the relay gives now.
    await runInDurableObject(a.stub, (_sylo, { storage }) => storage.kv.put(`${OWN_CHAT_KEY_PREFIX}pause`, { paused: true, changed: 4, head: 4 }));
    expect(await chat.api.tellPaused({ account: a.id, paused: true, head: 100 })).toEqual({ ok: true });
    later(6000);
    expect((await chat.say(passes.b, b.phone)).body.error).toBe("waiting");
    await eventually(async () => expectTaken(await chat.say(passes.b, b.phone)));
    expect(await a.asked(b, chat.chat)).toMatchObject({ paused: false });
  });
});

describe("a dev user's reset", { timeout: FLOW_MS }, () => {
  it("leaves the list of chats, which the other people's chats go on with", async () => {
    const { a, b } = await talking();
    await eventually(async () => expect(await a.row(b)).toMatchObject({ newest: { seq: 1 } }));
    const row = await a.row(b);
    expect(await a.stub.clearForDev(a.person.name)).toBe("cleared");
    await a.stub.restartForDev(a.person.name).catch(() => undefined);
    await eventually(async () => expect(await a.row(b)).toEqual(row));
  });
});

describe("an object that ends while a chat is still to be told", { timeout: FLOW_MS }, () => {
  it("tells it from its alarm when it starts again", async () => {
    const { a, b, chat } = await talking();
    const theirs = await a.pass(b, a.person.other);
    await runInDurableObject(a.stub, (_sylo, { storage }) => {
      const [pass] = storage.sql.exec("SELECT chat, device, until FROM own_chat_passes WHERE device = ?", theirs.device).toArray();
      storage.sql.exec("INSERT INTO own_chat_ends (chat, device, until) VALUES (?, ?, ?)", pass?.chat ?? "", pass?.device ?? "", pass?.until ?? 0);
    });
    await runInDurableObject(a.stub, (_sylo, state) => state.abort("ends here")).catch(() => undefined);
    expect((await chat.get(theirs, "messages")).status).toBe(200);
    await alarm(a, 1000);
    expect((await chat.get(theirs, "messages")).body.error).toBe("no_pass");
  });
});

/** A pass for a group as `friend`'s first device gets it from their own object, or the refusal's code. */
async function groupPass(friend: Friend, chat: string, make = false): Promise<GroupPass> {
  const answer = await friend.ask("POST", "pass", { chat, ...(make ? { make: true } : {}) });
  if (answer.status !== 200) {
    throw new Error(`no pass: ${JSON.stringify(answer.body)}`);
  }
  const bytes = decodeBase64url(answer.body.pass) ?? new Uint8Array();
  return { bytes, hash: new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), device: b64u(friend.person.device.info().id) };
}

/** A group's row in `friend`'s list, as a device that knows groups reads it. */
async function groupRow(friend: Friend, chat: string): Promise<Record<string, unknown> | undefined> {
  const answer = await friend.ask("GET", `list?${CHATS_KINDS_QUERY}=${CHATS_GROUP_KIND}`);
  return (answer.body.chats as Record<string, unknown>[]).find((row) => row.chat === chat);
}

describe("a group, with its people's real objects (rules 38 to 53)", { timeout: FLOW_MS }, () => {
  it("is made under a make pass, takes its people by invite and join, rings each by their own setting, and is no older build's", async () => {
    const all = await friends();
    const { a, b } = all;
    const group = GroupChat.of([a.phone, b.phone]);
    const made = await groupPass(a, group.chat, true);
    group.expectOk(await group.begin(made, a.phone), "the make");
    await eventually(async () => expect(await groupRow(a, group.chat)).toMatchObject({ kind: "group", state: "member", alerts: "all" }));
    group.expectOk(await group.invite(made, a.phone, b.phone), "the invite");
    await eventually(async () => expect(await groupRow(b, group.chat)).toMatchObject({ state: "invited", by: a.id }));
    group.expectOk(await group.join(await groupPass(b, group.chat), b.phone), "the join");
    await eventually(async () => expect(await groupRow(b, group.chat)).toMatchObject({ state: "member" }));
    expect((await groupRow(b, group.chat))?.by).toBeUndefined();
    const joined = await groupPass(b, group.chat);
    expectTaken(await group.say(made, a.phone, { renew: true, mentions: [b.phone] }));
    await eventually(async () => expect(await groupRow(b, group.chat)).toMatchObject({ newest: { mine: false }, unread: 1 }));
    await eventually(() => expect(alertsOf(all, b)).toHaveLength(1));
    expect((await b.ask("POST", "set", { chat: group.chat, alerts: "mentions" })).body).toMatchObject({ row: { alerts: "mentions" } });
    later(6000);
    expectTaken(await group.say(made, a.phone));
    await eventually(async () => expect(await groupRow(b, group.chat)).toMatchObject({ unread: 2 }));
    expect(alertsOf(all, b)).toHaveLength(1);
    expectTaken(await group.say(joined, b.phone));
    await eventually(async () => expect(await groupRow(b, group.chat)).toMatchObject({ newest: { mine: true }, unread: 0 }));
    // An older build, which asks with no `kinds`, never meets the group.
    expect((await b.rows()).map(({ chat }) => chat)).toEqual([]);
  });
});
