// What a chat's own object says by itself: to the devices whose sockets are open, to the two people's own objects, and at the end of an account and of a chat
// (docs/specs/chats/v1.md, rules 8, 12, 15 to 17, 26 to 28 and 31).
import { abortAllDurableObjects, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { CHAT_PASS_MS, CHAT_PING, chatCloseCodes } from "@sylo/protocol/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testBuild } from "../test-peers.ts";
import { ask, atNoon, b64u, ChatPair, ChatPerson, eventually, expectRefused, expectTaken, type Live, later, ownObject, random } from "./test-chat.ts";

beforeEach(atNoon);
afterEach(() => {
  vi.useRealTimers();
});

const types = ({ frames }: Live): readonly string[] => frames.map(({ type }) => type);
const alarm = (chat: ChatPair): Promise<void> => runInDurableObject(chat.stub, (object) => object.alarm());
const state = async (chat: ChatPair, pass: Parameters<ChatPair["get"]>[0]) => (await chat.get(pass, "messages")).body.now.state;

describe.skipIf(testBuild() === undefined)("a chat's socket", () => {
  it("shows both people's devices each thing as it is stored, in the order it was", async () => {
    const { chat, a, b } = await ChatPair.open();
    const second = await chat.pass(chat.a, "read");
    const sockets = [await chat.live(a), await chat.live(second), await chat.live(b)];
    for (const { frames } of sockets) {
      expect(frames).toMatchObject([{ type: "now", newest: { seq: 1 }, epoch: 1, state: null }]);
      expect(frames[0]).toHaveProperty("removals", { n: 0 });
    }
    chat.b.nextCard();
    const entries = chat.entry(chat.b);
    chat.logged(chat.b, entries);
    const kept = chat.message(chat.b);
    expectTaken(await chat.say(b, chat.b, { renew: true, entries, id: kept.id }));
    await ask(chat.chat, "POST", "unopened", { pass: a.bytes, body: { epoch: 2 } });
    const removal = chat.removal(chat.b, kept.id);
    expectTaken(await chat.remove(b, removal));
    for (const live of sockets) {
      await eventually(() => expect(types(live)).toEqual(["now", "entries", "set", "message", "unopened", "removal"]));
      expect(live.frames[1]).toEqual({ type: "entries", n: 3, entries: entries.map(b64u) });
      expect(live.frames[3]).toMatchObject({ seq: 2, id: b64u(kept.id), from: chat.b.id });
      expect(live.frames[5]).toEqual({ type: "removal", n: 1, seq: 2, id: b64u(kept.id), removal: b64u(removal) });
    }
    // A socket opened later says so in its first frame, and the one that was away asks for what it missed.
    const opened = (await chat.live(second)).frames;
    expect(opened).toMatchObject([{ type: "now", removals: { n: 1, id: b64u(kept.id) } }]);
    // it carries the object's clock, which a device signs a member entry's time by (rules 10 and 39)
    expect(Math.abs((opened[0] as { at: number }).at - Date.now())).toBeLessThan(5000);
    // An own set nobody else sees: saying "it didn't open" twice shows nothing twice.
    await ask(chat.chat, "POST", "unopened", { pass: a.bytes, body: { epoch: 2 } });
    expectTaken(await chat.get(a, "keys"));
    expect(sockets.map(types).map(({ length }) => length)).toEqual([6, 6, 6]);
  });

  it("outlives the object's sleep, and a `ping` is answered", async () => {
    const { chat, a, b } = await ChatPair.open();
    const live = await chat.live(b);
    await evictDurableObject(chat.stub, { webSockets: "hibernate" });
    live.socket.send(CHAT_PING);
    await eventually(() => expect(live.pongs()).toBe(1));
    expectTaken(await chat.say(a, chat.a));
    await eventually(() => expect(types(live)).toContain("message"));
  });

  it("takes nothing from a device, and one without an upgrade is no socket", async () => {
    const { chat, a } = await ChatPair.open();
    expectRefused(await chat.get(a, "live"), "invalid_request");
    const live = await chat.live(a);
    live.socket.send("hello");
    await eventually(() => expect(live.closed()).toBe(chatCloseCodes.notTaken));
  });

  it("closes when its pass ends: by its time, by its device's removal, and by all of a person's", async () => {
    const { chat, a, b } = await ChatPair.open();
    const other = await chat.pass(chat.a);
    const [first, second, theirs] = [await chat.live(a), await chat.live(other), await chat.live(b)];
    await chat.api.endPasses({ account: chat.a.id, device: a.device });
    await eventually(() => expect(first.closed()).toBe(chatCloseCodes.passEnded));
    expect([second.closed(), theirs.closed()]).toEqual([undefined, undefined]);
    await chat.api.endPasses({ account: chat.a.id });
    await eventually(() => expect(second.closed()).toBe(chatCloseCodes.passEnded));
    later(CHAT_PASS_MS);
    await alarm(chat);
    await eventually(() => expect(theirs.closed()).toBe(chatCloseCodes.passEnded));
    expect(await chat.rows("SELECT count(*) AS n FROM passes")).toEqual([{ n: 0 }]);
  });

  it("is one for each device: a newer one closes the older, and nobody else's", async () => {
    const { chat, a, b } = await ChatPair.open();
    const other = await chat.pass(chat.a);
    const [older, second, theirs] = [await chat.live(a), await chat.live(other), await chat.live(b)];
    const newer = await chat.live(await chat.pass(chat.a, "read", a.device));
    await eventually(() => expect(older.closed()).toBe(chatCloseCodes.replaced));
    // Under the same pass it is no different.
    const newest = await chat.live(a);
    await eventually(() => expect(newer.closed()).toBe(chatCloseCodes.replaced));
    expectTaken(await chat.say(b, chat.b));
    for (const live of [newest, second, theirs]) {
      await eventually(() => expect(types(live)).toEqual(["now", "message"]));
      expect(live.closed()).toBeUndefined();
    }
    expect([types(older), types(newer)]).toEqual([["now"], ["now"]]);
  });

  it("shows nothing more once its pass is over, even before the alarm that closes it", async () => {
    const { chat, b } = await ChatPair.open();
    const live = await chat.live(b);
    later(CHAT_PASS_MS);
    const a = await chat.pass(chat.a);
    expectTaken(await chat.say(a, chat.a));
    await eventually(() => expect(live.closed()).toBe(chatCloseCodes.passEnded));
    expect(types(live)).toEqual(["now"]);
  });
});

describe.skipIf(testBuild() === undefined)("a state", () => {
  it("is told each person as theirs or as `waiting`, never whose the other one is, and stops messages alone", async () => {
    const { chat, a, b } = await ChatPair.open();
    const [mine, theirs] = [await chat.live(a), await chat.live(b)];
    // An own object from before 1.6 that set the pause says so when it is asked again too.
    await chat.says(chat.a, { ...chat.a.said, paused: true, head: 7 });
    expect(await chat.api.tellPaused({ account: chat.a.id, paused: true, head: 7 })).toEqual({ ok: true });
    await eventually(() => expect(mine.frames.at(-1)).toEqual({ type: "state", state: "paused" }));
    await eventually(() => expect(theirs.frames.at(-1)).toEqual({ type: "state", state: "waiting" }));
    expectRefused(await chat.say(a, chat.a), "paused");
    expectRefused(await chat.say(b, chat.b), "waiting");
    // An entry goes in, and lifts nothing.
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    expect(await state(chat, a)).toBe("paused");
    // An older number, and the same one, change nothing; a higher one lifts it.
    for (const head of [6, 7]) {
      await chat.api.tellPaused({ account: chat.a.id, paused: false, head });
      expect(await state(chat, a)).toBe("paused");
    }
    await chat.api.tellPaused({ account: chat.a.id, paused: false, head: 8 });
    await eventually(() => expect(theirs.frames.at(-1)).toEqual({ type: "state", state: null }));
    expectTaken(await chat.say(b, chat.b, { renew: true }));
  });

  it("of a lock-out goes before a pause, and the two are kept apart", async () => {
    const { chat, a, b } = await ChatPair.open();
    await chat.a.lockOut();
    await chat.says(chat.a);
    await chat.api.tellPaused({ account: chat.a.id, paused: true, head: 7 });
    await chat.api.tellLine({ account: chat.a.id, ...chat.a.said });
    expect([await state(chat, a), await state(chat, b)]).toEqual(["card_needed", "waiting"]);
    expectTaken(await chat.put(a, chat.a));
    expect([await state(chat, a), await state(chat, b)]).toEqual(["paused", "waiting"]);
    // Both people's at once: each hears of their own.
    await chat.api.tellPaused({ account: chat.b.id, paused: true, head: 1 });
    expect([await state(chat, a), await state(chat, b)]).toEqual(["paused", "paused"]);
  });

  it("comes with the first answer too: a person whose chats are paused already", async () => {
    const chat = await ChatPair.make();
    await chat.says(chat.b, { ...chat.b.said, paused: true, head: 3 });
    const a = await chat.pass(chat.a);
    await chat.enter(a);
    expectRefused(await chat.say(a, chat.a), "waiting");
    await chat.api.tellPaused({ account: chat.b.id, paused: false, head: 4 });
    expectTaken(await chat.say(a, chat.a));
  });

  it("of a pause has the chat ask that member's own object again when it refuses a message for it, once in 60000 ms, until a lift is taken", async () => {
    const { chat, a, b } = await ChatPair.open();
    // A pause an own object set before 1.6, and the same object still says so: it was told with the head's number 7.
    await chat.says(chat.b, { ...chat.b.said, paused: true, head: 7 });
    await chat.api.tellPaused({ account: chat.b.id, paused: true, head: 7 });
    const asks = async () => (await chat.told(chat.b, "asked")).length;
    const before = await asks();
    expectRefused(await chat.say(a, chat.a), "waiting");
    await eventually(async () => expect(await asks()).toBe(before + 1));
    // Whoever sends it, no more within the minute.
    later(59_999);
    expectRefused(await chat.say(a, chat.a), "waiting");
    expectRefused(await chat.say(b, chat.b), "paused");
    later(1);
    expectRefused(await chat.say(b, chat.b), "paused");
    await eventually(async () => expect(await asks()).toBe(before + 2));
    // The own object, now of 1.6, lifts it with a lower number than the one the chat holds: a lift asked for so is taken whatever its number.
    await chat.says(chat.b, { ...chat.b.said, paused: false, head: 3 });
    later(60_000);
    expectRefused(await chat.say(a, chat.a), "waiting");
    await eventually(async () => expect(await state(chat, a)).toBeNull());
    expect(await chat.rows("SELECT paused, head FROM members WHERE account = ?", chat.b.id)).toEqual([{ paused: 0, head: 7 }]);
    expectTaken(await chat.say(a, chat.a));
    // Lifted, nothing is asked any more, and a late notice of the old pause puts nothing back.
    later(60_000);
    expectTaken(await chat.say(a, chat.a));
    await chat.api.tellPaused({ account: chat.b.id, paused: true, head: 7 });
    expect(await state(chat, a)).toBeNull();
    expect(await asks()).toBe(before + 3);
  });

  it("of a pause takes a lift with a lower number only when it asked for it so: a notice of one is no news", async () => {
    const { chat, a } = await ChatPair.open();
    await chat.api.tellPaused({ account: chat.b.id, paused: true, head: 7 });
    await chat.api.tellPaused({ account: chat.b.id, paused: false, head: 3 });
    expect(await state(chat, a)).toBe("waiting");
  });

  it("comes with every answer, by its head's number: a lift the chat never heard of doesn't leave it paused", async () => {
    const { chat, a } = await ChatPair.open();
    await chat.api.tellPaused({ account: chat.a.id, paused: true, head: 7 });
    const asked = async (head: number, paused: boolean) => {
      chat.a.restate(Date.now() - 1000 + head);
      chat.a.nextCard();
      await chat.says(chat.a, { ...chat.a.said, paused, head });
      expectTaken(await chat.put(a, chat.a));
      return await state(chat, a);
    };
    // An answer by the head it knows, or an older one, lifts nothing.
    expect([await asked(6, false), await asked(7, false), await asked(8, false), await asked(9, true)]).toEqual(["paused", "paused", null, "paused"]);
  });
});

describe.skipIf(testBuild() === undefined)("a bell", () => {
  it("rings at once, then at most once in 5000 ms with the newest message's alert and how many there were in all", async () => {
    const { chat, a } = await ChatPair.open();
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(1));
    const alert = b64u(random(2304));
    for (let sent = 0; sent < 9; sent += 1) {
      expectTaken(await chat.say(a, chat.a));
    }
    const last = chat.message(chat.a, { body: { alert } });
    expectTaken(await chat.send(a, chat.a, last));
    // Of all that wait, one alert is kept.
    expect(await chat.rows("SELECT seq, length(alert) AS size FROM bells")).toEqual([{ seq: 11, size: 2304 }]);
    const at = Date.now();
    later(4999);
    await alarm(chat);
    expect(await chat.told(chat.b, "rang")).toHaveLength(1);
    later(1);
    await alarm(chat);
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(2));
    const [first, second] = await chat.told(chat.b, "rang");
    expect(first).toMatchObject({ chat: chat.chat, account: chat.b.id, sender: chat.a.id, seq: 1, count: 1 });
    expect(second).toMatchObject({ seq: 11, count: 11, id: b64u(last.id), at });
    expect(b64u(second?.alert ?? new Uint8Array())).toBe(alert);
    // Nothing waits any more, and nothing is kept of it.
    expect(await chat.rows("SELECT count(*) AS n FROM bells")).toEqual([{ n: 0 }]);
    later(60_000);
    await alarm(chat);
    expect(await chat.told(chat.b, "rang")).toHaveLength(2);
    // The sender's own object hears how far it went, with no alert, and never a bell.
    await eventually(async () => expect((await chat.told(chat.a, "sent")).at(-1)).toMatchObject({ chat: chat.chat, seq: 11, at }));
    expect(await chat.told(chat.a, "rang")).toEqual([]);
  });

  it("that nobody heard rings again at growing gaps, through a restart, and stands for what came meanwhile", async () => {
    const { chat, a, b } = await ChatPair.open();
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(1));
    await ownObject(chat.b).fails(true);
    later(5000);
    expectTaken(await chat.say(a, chat.a));
    const due = async () => Number((await chat.rows("SELECT due FROM owed WHERE account = ? AND what = 'ring'", chat.b.id))[0]?.due) - Date.now();
    for (const gap of [5000, 10_000, 20_000]) {
      await eventually(async () => expect(await due()).toBe(gap));
      later(gap);
      await alarm(chat);
    }
    await eventually(async () => expect(await due()).toBe(40_000));
    // One's own messages aren't counted.
    expectTaken(await chat.say(b, chat.b));
    expectTaken(await chat.say(a, chat.a));
    await abortAllDurableObjects();
    await ownObject(chat.b).fails(false);
    later(40_000);
    await alarm(chat);
    await eventually(async () => expect((await chat.told(chat.b, "rang")).at(-1)).toMatchObject({ seq: 4, count: 3 }));
  });

  it("on its way when more comes leaves that to the next one, and none rings again for what was heard", async () => {
    const { chat, a } = await ChatPair.open();
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(1));
    later(5000);
    await ownObject(chat.b).holds("all", "rang");
    expectTaken(await chat.say(a, chat.a));
    await eventually(async () => expect(await ownObject(chat.b).held()).toBe(1));
    const meanwhile = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, meanwhile));
    await ownObject(chat.b).holds("none");
    // The third waits for a bell of its own, and once it is removed there is nothing left that wasn't heard.
    const owed = "SELECT due FROM owed WHERE account = ? AND what = 'ring'";
    await eventually(async () => expect(await chat.rows(owed, chat.b.id)).toEqual([{ due: Date.now() + 5000 }]));
    expectTaken(await chat.remove(a, chat.removal(chat.a, meanwhile.id)));
    later(5000);
    await alarm(chat);
    await eventually(async () => expect(await chat.rows(owed, chat.b.id)).toEqual([]));
    expect((await chat.told(chat.b, "rang")).map(({ seq }) => seq)).toEqual([1, 2]);
  });

  it("whose newest message is removed while it waits stands for the newest one left, with no alert", async () => {
    const { chat, a } = await ChatPair.open();
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(1));
    const [left, between, gone] = [chat.message(chat.a), chat.message(chat.a, { count: 3 }), chat.message(chat.a, { count: 4 })];
    for (const message of [left, between, gone]) {
      expectTaken(await chat.send(a, chat.a, message));
    }
    for (const { id } of [between, gone]) {
      expectTaken(await chat.remove(a, chat.removal(chat.a, id)));
    }
    later(5000);
    await alarm(chat);
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(2));
    const [, second] = await chat.told(chat.b, "rang");
    expect(second).toMatchObject({ seq: 2, count: 2, id: b64u(left.id) });
    expect(second?.alert).toBeUndefined();
    // The count goes on from every message there was, so one that comes next is never taken for one of before.
    later(5000);
    expectTaken(await chat.say(a, chat.a));
    await eventually(async () => expect((await chat.told(chat.b, "rang")).at(-1)).toMatchObject({ seq: 5, count: 5, alert: expect.any(Uint8Array) }));
  });

  it("doesn't ring for a message that was removed before it could", async () => {
    const { chat, a } = await ChatPair.open();
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(1));
    const gone = chat.message(chat.a);
    await chat.send(a, chat.a, gone);
    expectTaken(await chat.remove(a, chat.removal(chat.a, gone.id)));
    later(5000);
    await alarm(chat);
    await eventually(async () => expect(await chat.rows("SELECT count(*) AS n FROM owed WHERE what = 'ring'")).toEqual([{ n: 0 }]));
    expect(await chat.told(chat.b, "rang")).toHaveLength(1);
  });
});

describe.skipIf(testBuild() === undefined)("an account that is gone", () => {
  it("takes its envelopes and passes with it, and leaves what the other needs to check the rest", async () => {
    const { chat, a, b } = await ChatPair.open();
    const taken = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, taken));
    const removal = chat.removal(chat.a, taken.id);
    expectTaken(await chat.remove(a, removal));
    const kept = chat.message(chat.b);
    expectTaken(await chat.send(b, chat.b, kept));
    const [mine, theirs] = [await chat.live(a), await chat.live(b)];
    for (let told = 0; told < 2; told += 1) {
      expect(await chat.api.tellGone({ account: chat.a.id })).toEqual({ ok: true });
    }
    await eventually(() => expect(mine.closed()).toBe(chatCloseCodes.passEnded));
    await eventually(() => expect(types(theirs)).toEqual(["now", "gone"]));
    expectRefused(await chat.get(a, "messages"), "no_pass");
    const until = Date.now() + 1000;
    const again = { hash: random(32), account: chat.a.id, other: chat.b.id, device: b64u(random(16)), kind: "read" as const, until };
    expect(await chat.api.placePass(again)).toEqual({ ok: false, code: "gone" });
    const { messages, now } = (await chat.get(b, "messages")).body;
    expect(now).toMatchObject({ gone: true, newest: { seq: 3 }, removals: { n: 1, id: b64u(taken.id) } });
    expect(Math.abs(now.at - Date.now())).toBeLessThan(5000);
    expect(messages.map((row: { envelope?: string; removal?: string }) => [row.envelope === undefined, row.removal])).toEqual([
      [true, undefined],
      [true, b64u(removal)],
      [false, undefined],
    ]);
    expect((await chat.get(b, "log")).body.entries).toHaveLength(2);
    expectRefused(await chat.say(b, chat.b), "gone");
    // The other person can still take back a message of theirs, and the number goes on from what the one who is gone took back.
    expectTaken(await chat.remove(b, chat.removal(chat.b, kept.id)));
    expect((await chat.get(b, "removals")).body.removals).toMatchObject([
      { n: 1, seq: 2, id: b64u(taken.id), removal: b64u(removal) },
      { n: 2, seq: 3, id: b64u(kept.id) },
    ]);
    await eventually(async () => expect(await chat.told(chat.b, "gone")).toEqual([{ what: "gone", chat: chat.chat, other: chat.a.id }]));
  });

  it("is told to the other's own object again until it hears", async () => {
    const { chat } = await ChatPair.open();
    await ownObject(chat.b).fails(true);
    await chat.api.tellGone({ account: chat.a.id });
    await eventually(async () => expect(await chat.rows("SELECT tries FROM owed WHERE what = 'gone'")).toEqual([{ tries: 1 }]));
    await ownObject(chat.b).fails(false);
    later(1000);
    await alarm(chat);
    await eventually(async () => expect(await chat.told(chat.b, "gone")).toHaveLength(1));
  });

  it("before the first message, by its own object's first answer", async () => {
    const chat = await ChatPair.make();
    await chat.says(chat.b, { gone: true });
    const a = await chat.pass(chat.a);
    expect((await chat.get(a, "messages")).body.now).toMatchObject({ gone: true, state: "card_needed" });
    expectRefused(await chat.say(a, chat.a, { renew: false, epoch: 1, secret: random(32) }), "gone");
  });

  it("and the other one too: the object is wiped whole, and the same name begins again", async () => {
    const { chat, b } = await ChatPair.open();
    const live = await chat.live(b);
    await chat.api.tellGone({ account: chat.a.id });
    await chat.api.tellGone({ account: chat.b.id });
    await eventually(() => expect(live.closed()).toBe(chatCloseCodes.passEnded));
    const left = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'";
    expect(await chat.rows(left)).toEqual([]);
    expect(await runInDurableObject(chat.stub, (_object, { storage }) => storage.getAlarm())).toBeNull();
    // What comes late finds nothing, and makes nothing.
    expectRefused(await chat.get(b, "messages"), "no_pass");
    expect(await chat.api.tellGone({ account: chat.b.id })).toEqual({ ok: true });
    expect(await chat.api.tellLine({ account: chat.a.id, rotations: 1 })).toEqual({ ok: true });
    await alarm(chat);
    expect(await chat.rows(left)).toEqual([]);
    const fresh = await chat.pass(chat.a);
    expect((await chat.get(fresh, "messages")).body.now.newest.seq).toBe(0);
  });
});

describe.skipIf(testBuild() === undefined)("an end that fails half way", () => {
  it("is tried again, and until then the chat is still there", async () => {
    const { chat } = await ChatPair.open();
    await chat.api.tellGone({ account: chat.a.id });
    await runInDurableObject(chat.stub, (_object, { storage }) => {
      vi.spyOn(storage, "deleteAll").mockRejectedValueOnce(new Error("the delete failed"));
    });
    await expect(chat.api.tellGone({ account: chat.b.id })).rejects.toThrow();
    expect(await chat.rows("SELECT count(*) AS n FROM members WHERE gone = 1")).toEqual([{ n: 2 }]);
    // Whether by its own alarm or by the own object that tells it again.
    later(1000);
    await alarm(chat);
    expect(await chat.rows("SELECT count(*) AS n FROM sqlite_master WHERE name = 'members'")).toEqual([{ n: 0 }]);
    expect(await runInDurableObject(chat.stub, (_object, { storage }) => storage.getAlarm())).toBeNull();
  });
});

describe.skipIf(testBuild() === undefined)("a notice", () => {
  it("about someone who isn't in the chat is refused, and one to a chat that was never made keeps nothing", async () => {
    const { chat } = await ChatPair.open();
    const { id: account } = await ChatPerson.make();
    for (const told of [
      chat.api.tellGone({ account }),
      chat.api.tellPaused({ account, paused: true, head: 1 }),
      chat.api.tellLine({ account, rotations: 3 }),
      chat.api.endPasses({ account }),
    ]) {
      expect(await told).toEqual({ ok: false, code: "not_found" });
    }
    const unused = await ChatPair.make();
    expect(await unused.api.tellGone({ account: unused.a.id })).toEqual({ ok: true });
    expect(await unused.rows("SELECT count(*) AS n FROM sqlite_master WHERE name = 'members'")).toEqual([{ n: 0 }]);
  });
});
