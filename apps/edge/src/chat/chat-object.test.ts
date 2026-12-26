// A chat's own object in workerd, asked as devices ask it: through the Worker's route, with passes a stand-in for each person's own object placed. Passes, a
// send with the order of its checks, key sets, removals, reading and the bounds (docs/specs/chats/v1.md, rules 1 to 12, 24, 27 and 33).
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { CHAT_PAGE, CHAT_PASS_MS, MAX_CHAT_BODY } from "@sylo/protocol/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testBuild } from "../test-peers.ts";
import { DAY_BYTES, DAY_MESSAGES, OBJECT_BYTES, PASS_REQUESTS, PERSON_BYTES } from "./chat-rules.ts";
import {
  ask,
  atNoon,
  b64u,
  ChatPair,
  ChatPerson,
  eventually,
  expectRefused,
  expectTaken,
  forged,
  later,
  type Message,
  ownObject,
  random,
} from "./test-chat.ts";

const world = globalThis as { chatWorld?: { readonly deployment?: string; readonly storedBytes?: number } | undefined };

beforeEach(atNoon);
afterEach(() => {
  vi.useRealTimers();
  world.chatWorld = undefined;
});

const tables = (chat: ChatPair) => chat.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'");

describe.skipIf(testBuild() === undefined)("a pass", () => {
  it("is asked for alike of a chat that was never used and of one that is, and a name nobody has a pass for keeps nothing", async () => {
    const { chat } = await ChatPair.open();
    const unused = await ChatPair.make();
    for (const pass of [undefined, random(32), random(31), new Uint8Array()]) {
      const asked = { ...(pass === undefined ? {} : { pass }) };
      expectRefused(await ask(chat.chat, "GET", "messages", asked), "no_pass");
      expectRefused(await ask(unused.chat, "GET", "messages", asked), "no_pass");
    }
    expect(await tables(unused)).toEqual([]);
  });

  it("is taken only for the two accounts the name is made of, and one of another chat opens nothing here", async () => {
    const { chat, a } = await ChatPair.open();
    const stranger = await ChatPerson.make();
    const placed = { hash: random(32), device: b64u(random(16)), kind: "send" as const, until: Date.now() + 1000 };
    for (const [account, other] of [
      [stranger.id, chat.a.id],
      [chat.a.id, stranger.id],
      [chat.a.id, chat.a.id],
      ["", chat.b.id],
      [`${chat.a.id}A`, chat.b.id],
    ] as const) {
      expect(await chat.api.placePass({ ...placed, account, other })).toEqual({ ok: false, code: "not_found" });
    }
    // The same person's pass of another of their chats, and this one's in that one.
    const second = new ChatPair(chat.a, stranger);
    await second.says(stranger);
    const elsewhere = await second.pass(chat.a);
    expectRefused(await chat.get(elsewhere, "messages"), "no_pass");
    expectRefused(await second.get(a, "messages"), "no_pass");
    expectRefused(await chat.send(elsewhere, chat.a, chat.message(chat.a)), "no_pass");
  });

  it("is refused out of form, and never lasts longer than 600000 ms, whatever end it came with", async () => {
    const chat = await ChatPair.make();
    const good = {
      hash: random(32),
      account: chat.a.id,
      other: chat.b.id,
      device: b64u(random(16)),
      kind: "send" as const,
      until: Date.now() + 10 * CHAT_PASS_MS,
    };
    for (const wrong of [{ hash: random(31) }, { device: "" }, { device: b64u(random(15)) }, { until: Number.NaN }, { until: -1 }, { kind: "all" as "send" }]) {
      expect(await chat.api.placePass({ ...good, ...wrong })).toEqual({ ok: false, code: "invalid_request" });
    }
    expect(await tables(chat)).toEqual([]);
    expect(await chat.api.placePass(good)).toEqual({ ok: true });
    expect(await chat.rows("SELECT until FROM passes")).toEqual([{ until: Date.now() + CHAT_PASS_MS }]);
  });

  it("ends by itself, for one device, and for all of a person's devices", async () => {
    const { chat, a, b } = await ChatPair.open();
    const second = await chat.pass(chat.a);
    await chat.api.endPasses({ account: chat.a.id, device: a.device });
    expectRefused(await chat.get(a, "messages"), "no_pass");
    expectTaken(await chat.get(second, "messages"));
    await chat.api.endPasses({ account: chat.a.id });
    expectRefused(await chat.get(second, "messages"), "no_pass");
    later(CHAT_PASS_MS - 1);
    expectTaken(await chat.get(b, "messages"));
    later(1);
    expectRefused(await chat.get(b, "messages"), "no_pass");
  });

  it("takes 600 requests, the refused ones among them, and then says when it ends", async () => {
    const { chat, a, b } = await ChatPair.open();
    const [{ requests } = { requests: 0 }] = await chat.rows("SELECT requests FROM passes WHERE hash = ?", b64u(a.hash));
    // `a` put two entries and a message.
    expect(requests).toBe(3);
    await chat.rows("UPDATE passes SET requests = ? WHERE hash = ?", PASS_REQUESTS - 1, b64u(a.hash));
    expectRefused(await chat.get(a, "messages?wrong=1"), "invalid_request");
    later(1000);
    const full = await chat.get(a, "messages");
    expectRefused(full, "slow_down");
    expect(Number(full.headers.get("retry-after"))).toBe((CHAT_PASS_MS - 1000) / 1000);
    expectTaken(await chat.get(b, "messages"));
    // The own object places it once more, its first answer lost: it stays as used as it is.
    const again = { hash: a.hash, account: chat.a.id, other: chat.b.id, device: a.device, kind: "send" as const, until: Date.now() + CHAT_PASS_MS };
    expect(await chat.api.placePass(again)).toEqual({ ok: true });
    expectRefused(await chat.get(a, "messages"), "slow_down");
  });

  it("that only reads sends nothing, puts entries in and removes its person's own messages", async () => {
    const { chat, a } = await ChatPair.open();
    const reads = await chat.pass(chat.a, "read");
    const kept = chat.message(chat.a);
    expectRefused(await chat.send(reads, chat.a, kept), "read_only");
    // Before its form is looked at (rule 9, step 1).
    expectRefused(await ask(chat.chat, "POST", "messages", { pass: reads.bytes, body: "{" }), "read_only");
    expectTaken(await chat.send(a, chat.a, kept));
    expectTaken(await chat.get(reads, "messages"));
    chat.a.nextCard();
    expectTaken(await chat.put(reads, chat.a));
    expectTaken(await chat.remove(reads, chat.removal(chat.a, kept.id)));
  });
});

describe.skipIf(testBuild() === undefined)("where chats are closed", () => {
  it.each(["production", "standalone", "home", "elsewhere"])("%s refuses everything in the object itself, and keeps nothing", async (deployment) => {
    world.chatWorld = { deployment };
    const chat = await ChatPair.make();
    const closed = { ok: false, code: "not_available" };
    const { id: account } = chat.a;
    const pass = { hash: random(32), account, other: chat.b.id, device: b64u(random(16)), kind: "send" as const, until: Date.now() + 1000 };
    expect(await chat.api.placePass(pass)).toEqual(closed);
    expect(await chat.api.endPasses({ account })).toEqual(closed);
    expect(await chat.api.tellLine({ account, rotations: 1 })).toEqual(closed);
    expect(await chat.api.tellPaused({ account, paused: true, head: 1 })).toEqual(closed);
    expect(await chat.api.tellGone({ account })).toEqual(closed);
    const answer = await chat.stub.fetch(`https://chat.invalid/chat/${chat.chat}/messages`);
    expect([answer.status, await answer.json()]).toEqual([403, { error: "not_available" }]);
    expect(await tables(chat)).toEqual([]);
  });
});

describe.skipIf(testBuild() === undefined)("a chat that was just made", () => {
  it("takes nothing until both people's own objects answered, and asks each again until they do", async () => {
    const chat = new ChatPair(await ChatPerson.make(), await ChatPerson.make());
    await chat.says(chat.a);
    const a = await chat.pass(chat.a);
    expectRefused(await chat.get(a, "messages"), "unavailable");
    expectRefused(await chat.putLog(a, chat.entry(chat.a)), "unavailable");
    expect((await chat.told(chat.a, "asked")).map(({ chat: name, other, again }) => [name, other, again])).toEqual([[chat.chat, chat.b.id, false]]);
    await chat.says(chat.b);
    await chat.enter(a);
    // `a`'s own object was asked once: an answer that came isn't asked for again.
    expect(await chat.told(chat.a, "asked")).toHaveLength(1);
  });

  it("answers `unavailable` while an own object can't be reached, and is told by its alarm once it can", async () => {
    const chat = await ChatPair.make();
    await ownObject(chat.b).fails(true);
    const a = await chat.pass(chat.a);
    expectRefused(await chat.get(a, "messages"), "unavailable");
    await ownObject(chat.b).fails(false);
    later(60_000);
    await runInDurableObject(chat.stub, (object) => object.alarm());
    await eventually(async () => expect(await chat.rows("SELECT count(*) AS n FROM members WHERE answered = 1")).toEqual([{ n: 2 }]));
    expectTaken(await chat.get(a, "messages"));
  });

  it("sends nothing before both people have an entry: one's own state is theirs, and the other's `waiting`", async () => {
    const chat = await ChatPair.make();
    const [a, b] = [await chat.pass(chat.a), await chat.pass(chat.b)];
    const early = { renew: false, epoch: 1, secret: random(32) };
    expectRefused(await chat.say(a, chat.a, early), "card_needed");
    expectTaken(await chat.put(a, chat.a));
    expectRefused(await chat.say(a, chat.a, early), "waiting");
    expectRefused(await chat.say(b, chat.b, early), "card_needed");
    expectTaken(await chat.put(b, chat.b));
    expectTaken(await chat.say(b, chat.b));
  });
});

describe.skipIf(testBuild() === undefined)("a send", () => {
  it("is numbered from 1, whoever writes, and says when it was taken and the running hash after it", async () => {
    const { chat, a, b } = await ChatPair.open();
    later(5000);
    const second = await chat.say(b, chat.b);
    expect(second.body).toEqual({ seq: 2, at: Date.now(), run: b64u(chat.newest.run) });
    expect((await chat.say(a, chat.a)).body.seq).toBe(3);
    const { body } = await chat.get(a, "messages");
    expect(body.messages.map(({ seq, from, count }: { seq: number; from: string; count: number }) => [seq, from, count])).toEqual([
      [1, chat.a.id, 1],
      [2, chat.b.id, 1],
      [3, chat.a.id, 2],
    ]);
  });

  it("is refused out of form: a member too many or missing, a size, and an envelope for anything but this message here", async () => {
    const { chat, a } = await ChatPair.open();
    const good = chat.message(chat.a);
    const other = await ChatPair.make();
    const wrong: Record<string, unknown>[] = [
      { ...good.body, more: 1 },
      { ...good.body, alert: undefined },
      { ...good.body, alert: b64u(random(2303)) },
      { ...good.body, id: b64u(random(15)) },
      { ...good.body, count: 0 },
      { ...good.body, count: "2" },
      { ...good.body, card: { ...chat.a.said, n: 1 } },
      { ...good.body, envelope: b64u(random(400)) },
      { ...good.body, envelope: b64u(random(20_481)) },
      { ...good.body, entries: [] },
      { ...good.body, entries: Array.from({ length: 5 }, () => b64u(random(8))) },
      // The envelope says another message, epoch, chat or sender than the body, the name and the pass do.
      { ...good.body, id: b64u(random(16)) },
      { ...good.body, epoch: 2 },
      { ...chat.message(chat.a, { chat: other.chat }).body },
      { ...chat.message(chat.b).body },
    ];
    for (const body of wrong) {
      expectRefused(await ask(chat.chat, "POST", "messages", { pass: a.bytes, body }), "invalid_request");
    }
    for (const body of ["", "null", "[]", "{", '"a"']) {
      expectRefused(await ask(chat.chat, "POST", "messages", { pass: a.bytes, body }), "invalid_request");
    }
    expectRefused(await ask(chat.chat, "POST", "messages", { pass: a.bytes, body: " ".repeat(MAX_CHAT_BODY + 1) }), "too_large");
    expectTaken(await chat.send(a, chat.a, good));
  });

  it("answers an id it knows as it did the first time, stores nothing more, and does so whatever became of the chat", async () => {
    const { chat, a } = await ChatPair.open();
    const message = chat.message(chat.a);
    const first = await chat.send(a, chat.a, message);
    later(3000);
    const same = async () => {
      const again = await ask(chat.chat, "POST", "messages", { pass: a.bytes, body: message.body });
      expect([again.status, again.body]).toEqual([200, first.body]);
    };
    await same();
    await chat.rows("UPDATE chat SET closed = 1");
    expectRefused(await chat.say(a, chat.a), "closed");
    await same();
    await chat.rows("UPDATE chat SET closed = 0");
    await chat.api.tellPaused({ account: chat.b.id, paused: true, head: 4 });
    expectRefused(await chat.say(a, chat.a), "waiting");
    await same();
    await chat.api.tellPaused({ account: chat.b.id, paused: false, head: 5 });
    await chat.rows("UPDATE members SET bytes = ?", PERSON_BYTES);
    expectRefused(await chat.say(a, chat.a), "chat_full");
    await same();
    await chat.api.tellGone({ account: chat.b.id });
    expectRefused(await chat.say(a, chat.a), "gone");
    await same();
    expect(await chat.rows("SELECT count(*) AS n FROM messages")).toEqual([{ n: 2 }]);
  });

  it("refuses with the first of two reasons, for each pair that stand next to each other", async () => {
    const { chat, a } = await ChatPair.open();
    // Paused, and an entry that isn't the log's next: rule 13's refusal comes before the state's.
    await chat.api.tellPaused({ account: chat.a.id, paused: true, head: 1 });
    const late = chat.entry(chat.a, { n: 9 });
    expectRefused(await chat.say(a, chat.a, { entries: late }), "log_moved", { n: chat.log.n, id: b64u(chat.log.id) });
    // Closed, and that entry.
    await chat.rows("UPDATE chat SET closed = 1");
    expectRefused(await chat.say(a, chat.a, { entries: late }), "closed");
    await chat.rows("UPDATE chat SET closed = 0");
    // Paused, and a log entry that isn't here. That entry, and an old card.
    const card = { rotations: 0, n: 7 };
    const unknown = { body: { log: 9 } };
    expectRefused(await chat.say(a, chat.a, unknown), "paused");
    await chat.api.tellPaused({ account: chat.a.id, paused: false, head: 2 });
    expectRefused(await chat.say(a, chat.a, { card, ...unknown }), "invalid_request");
    // An old card, and a set that isn't due. The set, and a count out of step.
    const early = chat.set(chat.a);
    expectRefused(await chat.say(a, chat.a, { card, ...early }), "old_card");
    expectRefused(await chat.say(a, chat.a, { ...early, count: 9 }), "not_due");
    // Out of step, and past a bound.
    await chat.rows("UPDATE members SET bytes = ?", PERSON_BYTES);
    const newest = { count: 1, hash: (await chat.get(a, "messages")).body.messages[0].hash };
    expectRefused(await chat.say(a, chat.a, { count: 9 }), "out_of_step", newest);
    expect(await chat.rows("SELECT count(*) AS n FROM messages")).toEqual([{ n: 1 }]);
  });

  it("gives one count to one of two devices that send at once, and the other learns what it missed", async () => {
    const { chat, a } = await ChatPair.open();
    const second = await chat.pass(chat.a);
    const [one, two] = [chat.message(chat.a), chat.message(chat.a)];
    const send = (pass: typeof a, message: typeof one) => ask(chat.chat, "POST", "messages", { pass: pass.bytes, body: message.body });
    const answers = await Promise.all([send(a, one), send(second, two)]);
    const taken = answers.filter(({ status }) => status === 200);
    const refused = answers.filter(({ status }) => status === 409);
    expect([taken.length, refused.length]).toEqual([1, 1]);
    const { body } = await chat.get(a, "messages");
    expect(refused[0]?.body).toEqual({ error: "out_of_step", count: 2, hash: body.messages[1].hash });
    // Signed again under the same id, with the next count: taken, once.
    const lost = answers[0]?.status === 409 ? one : two;
    expect((await send(a, answers[0]?.status === 409 ? two : one)).body).toEqual(taken[0]?.body);
    const again = chat.message(chat.a, { id: lost.id, count: 3 });
    expect((await send(second, again)).body.seq).toBe(3);
    expect((await send(a, again)).body.seq).toBe(3);
  });

  it("names no log entry above the newest, those it carries counted, or the other person's device would wait for it for good", async () => {
    const { chat, a, b } = await ChatPair.open();
    for (const log of [3, 4_294_967_295]) {
      expectRefused(await chat.say(b, chat.b, { body: { log } }), "invalid_request");
    }
    // An older one is the sender's word, and is kept as it was given.
    expectTaken(await chat.say(b, chat.b, { body: { log: 1 } }));
    chat.a.nextCard();
    const entries = chat.entry(chat.a);
    chat.logged(chat.a, entries);
    expectRefused(await chat.say(a, chat.a, { renew: true, entries, body: { log: 4 } }), "invalid_request");
    expect(await chat.rows("SELECT count(*) AS n FROM log")).toEqual([{ n: 2 }]);
    expectTaken(await chat.say(a, chat.a, { renew: true, entries }));
    expect(await chat.rows("SELECT log FROM messages ORDER BY seq")).toEqual([{ log: 2 }, { log: 1 }, { log: 3 }]);
  });

  it("names the card in use: an older or an unknown one of the sender's is `old_card`", async () => {
    const { chat, a } = await ChatPair.open();
    expectRefused(await chat.say(a, chat.a, { card: { rotations: 0, n: 2 } }), "old_card");
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    expectRefused(await chat.say(a, chat.a, { card: { rotations: 0, n: 1 } }), "old_card");
  });

  it("survives a restart between its storing and its answer: the retry has the first answer, and the bell still rings", async () => {
    const { chat, a } = await ChatPair.open();
    await eventually(async () => expect(await chat.told(chat.b, "rang")).toHaveLength(1));
    const message = chat.message(chat.a);
    const first = await chat.send(a, chat.a, message);
    await abortAllDurableObjects();
    const again = await ask(chat.chat, "POST", "messages", { pass: a.bytes, body: message.body });
    expect([again.status, again.body]).toEqual([200, first.body]);
    later(5000);
    await runInDurableObject(chat.stub, (object) => object.alarm());
    await eventually(async () => expect((await chat.told(chat.b, "rang")).at(-1)).toMatchObject({ seq: 2, count: 2 }));
  });
});

describe.skipIf(testBuild() === undefined)("a key set", () => {
  it("must come with the first message, and is taken only when one is due", async () => {
    const chat = await ChatPair.make();
    const a = await chat.pass(chat.a);
    await chat.enter(a);
    expectRefused(await chat.say(a, chat.a, { renew: false, epoch: 1, secret: random(32) }), "old_set");
    expectTaken(await chat.say(a, chat.a));
    expectRefused(await chat.say(a, chat.a, { renew: true }), "not_due");
    // The set of an epoch the chat has already, as the second of two devices that made one brings it.
    expectRefused(await chat.say(a, chat.a, { ...chat.set(chat.a, { epoch: 1 }) }), "old_set");
    // A message of an epoch the chat hasn't got yet, or is past.
    expectRefused(await chat.say(a, chat.a, { epoch: 2 }), "old_set");
  });

  it("is due after a new card of either person, and then no message goes without it", async () => {
    const { chat, a, b } = await ChatPair.open();
    chat.b.nextCard();
    expectTaken(await chat.put(b, chat.b));
    expectRefused(await chat.say(a, chat.a), "old_set");
    expectTaken(await chat.say(a, chat.a, { renew: true }));
    expect(chat.epoch).toBe(2);
    // The card may come beside the message that brings the set.
    chat.a.nextCard();
    const entries = chat.entry(chat.a);
    expectRefused(await chat.say(a, chat.a, { entries }), "old_set");
    chat.logged(chat.a, entries);
    expectTaken(await chat.say(a, chat.a, { renew: true, entries }));
    expect((await chat.get(b, "keys")).body.sets.map(({ epoch }: { epoch: number }) => epoch)).toEqual([1, 2, 3]);
  });

  it("is due once the person who didn't make it says it didn't open, said once for each and never by its maker", async () => {
    const { chat, a, b } = await ChatPair.open();
    const unopened = (pass: typeof a, epoch: number) => ask(chat.chat, "POST", "unopened", { pass: pass.bytes, body: { epoch } });
    expectTaken(await unopened(a, 1));
    expectTaken(await unopened(b, 2));
    expectRefused(await chat.say(a, chat.a, { renew: true }), "not_due");
    expectTaken(await unopened(b, 1));
    expectTaken(await unopened(b, 1));
    expect((await chat.get(b, "keys")).body.sets).toMatchObject([{ epoch: 1, unopened: true }]);
    expectRefused(await chat.say(b, chat.b), "old_set");
    expectTaken(await chat.say(b, chat.b, { renew: true }));
    // Said late of the set before: that one isn't the newest any more.
    expectTaken(await unopened(b, 1));
    expectRefused(await chat.say(a, chat.a, { renew: true }), "not_due");
    expectRefused(await ask(chat.chat, "POST", "unopened", { pass: b.bytes, body: { epoch: 0 } }), "invalid_request");
  });

  it("is refused for another chat, other people, a card or an entry the log hasn't got, a wrong signature, and one made by the other person", async () => {
    const chat = await ChatPair.make();
    const a = await chat.pass(chat.a);
    await chat.enter(a);
    const stranger = await ChatPerson.make();
    const twin = chat.a.twin();
    twin.nextCard();
    const good = chat.set(chat.a);
    const wrong = [
      new ChatPair(chat.a, stranger).set(chat.a, { log: chat.log }),
      chat.set(chat.a, { log: { n: 2, id: random(32) } }),
      chat.set(chat.a, { log: { n: 3, id: random(32) } }),
      chat.set(twin),
      chat.set(chat.b),
      { ...good, epoch: 2 },
      { ...good, set: random(300) },
      { ...good, set: forged(good.set) },
    ];
    for (const next of wrong) {
      expectRefused(await chat.say(a, chat.a, { ...next }), "bad_set");
    }
    expect(await chat.rows("SELECT count(*) AS n FROM keys")).toEqual([{ n: 0 }]);
  });

  it("of two devices that make one for the same epoch at once is taken from one of them", async () => {
    const chat = await ChatPair.make();
    const [a, b] = [await chat.pass(chat.a), await chat.pass(chat.b)];
    await chat.enter(a);
    const sends = [chat.message(chat.a, chat.set(chat.a)), chat.message(chat.b, chat.set(chat.b))];
    const answers = await Promise.all([a, b].map((pass, at) => ask(chat.chat, "POST", "messages", { pass: pass.bytes, body: sends[at]?.body })));
    expect(answers.map(({ status, body }) => [status, body.error]).sort()).toEqual([
      [200, undefined],
      [409, "old_set"],
    ]);
    expect(await chat.rows("SELECT (SELECT count(*) FROM keys) AS sets, (SELECT count(*) FROM messages) AS messages")).toEqual([{ sets: 1, messages: 1 }]);
  });

  it("that was right until the log moved is `old_set`, not `bad_set`", async () => {
    const chat = await ChatPair.make();
    const [a, b] = [await chat.pass(chat.a), await chat.pass(chat.b)];
    await chat.enter(a);
    const overtaken = chat.set(chat.a);
    chat.b.nextCard();
    expectTaken(await chat.put(b, chat.b));
    expectRefused(await chat.say(a, chat.a, { ...overtaken }), "old_set");
    expectTaken(await chat.say(a, chat.a));
  });
});

describe.skipIf(testBuild() === undefined)("a removal", () => {
  it("takes the envelope away, keeps the row, its hash and the removal, and gives the bytes back, once", async () => {
    const { chat, a, b } = await ChatPair.open();
    const message = chat.message(chat.a);
    await chat.send(a, chat.a, message);
    const bytes = async () => (await chat.rows("SELECT bytes, day_bytes FROM members WHERE account = ?", chat.a.id))[0];
    const before = await bytes();
    const removal = chat.removal(chat.a, message.id);
    expectTaken(await chat.remove(a, removal));
    expectTaken(await chat.remove(a, removal));
    const after = await bytes();
    expect(after?.bytes).toBe(Number(before?.bytes) - message.envelope.length);
    // The day's count is of what was sent that day, removed since or not.
    expect(after?.day_bytes).toBe(before?.day_bytes);
    const row = (await chat.get(b, "messages")).body.messages[1];
    expect(row).toMatchObject({ seq: 2, id: b64u(message.id), removal: b64u(removal), size: message.envelope.length });
    expect(row.envelope).toBeUndefined();
    expect(row.hash).toHaveLength(43);
    // The running hash goes on over it.
    expectTaken(await chat.say(a, chat.a));
  });

  it("has a number of its own, in the order they were taken, and a device that was away asks for those after the last it took", async () => {
    const { chat, a, b } = await ChatPair.open();
    const sent = [chat.message(chat.a)];
    expectTaken(await chat.send(a, chat.a, sent[0] as Message));
    for (const from of [chat.b, chat.a]) {
      const message = chat.message(from);
      expectTaken(await chat.send(from === chat.a ? a : b, from, message));
      sent.push(message);
    }
    const [first, theirs, last] = sent as [Message, Message, Message];
    const reader = await chat.pass(chat.b, "read");
    const removals = async (query = "") => (await chat.get(reader, `removals${query}`)).body;
    const newest = async () => (await chat.get(reader, "messages")).body.now.removals;
    expect([await newest(), await removals()]).toEqual([{ n: 0 }, { removals: [] }]);
    // Not in the order of the messages: the last goes first, and the other person's in between.
    const taken = [chat.removal(chat.a, last.id), chat.removal(chat.b, theirs.id), chat.removal(chat.a, first.id)] as const;
    expectTaken(await chat.remove(a, taken[0]));
    expect(await newest()).toEqual({ n: 1, id: b64u(last.id) });
    expectTaken(await chat.remove(b, taken[1]));
    // The same one again, and another one signed for the same message, get no number.
    expectTaken(await chat.remove(a, taken[0]));
    expectTaken(await chat.remove(a, chat.removal(chat.a, last.id)));
    expect(await newest()).toEqual({ n: 2, id: b64u(theirs.id) });
    expectTaken(await chat.remove(a, taken[2]));
    const all = [
      { n: 1, seq: 4, id: b64u(last.id), removal: b64u(taken[0]) },
      { n: 2, seq: 3, id: b64u(theirs.id), removal: b64u(taken[1]) },
      { n: 3, seq: 2, id: b64u(first.id), removal: b64u(taken[2]) },
    ];
    expect(await removals()).toEqual({ removals: all });
    expect(await removals("?after=0")).toEqual({ removals: all });
    expect(await removals("?after=1")).toEqual({ removals: all.slice(1) });
    expect(await removals("?after=3")).toEqual({ removals: [] });
    expect(await removals("?after=99")).toEqual({ removals: [] });
    expect(await newest()).toEqual({ n: 3, id: b64u(first.id) });
    // One that is refused takes no number.
    expectRefused(await chat.remove(a, chat.removal(chat.a, random(16))), "bad_removal", { detail: "unknown_message" });
    expect(await newest()).toEqual({ n: 3, id: b64u(first.id) });
  });

  it("of an object that was set back is told from the one that had its number before, by its message", async () => {
    const { chat, a } = await ChatPair.open();
    const one = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, one));
    const other = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, other));
    const newest = async () => (await chat.get(a, "messages")).body.now.removals;
    expectTaken(await chat.remove(a, chat.removal(chat.a, one.id)));
    expect(await newest()).toEqual({ n: 1, id: b64u(one.id) });
    // As a restore of the platform's leaves it: the removal never came.
    await runInDurableObject(chat.stub, (_object, state) => {
      state.storage.sql.exec("UPDATE messages SET envelope = x'01', removal = NULL, removed = NULL WHERE removed = 1");
    });
    expect(await newest()).toEqual({ n: 0 });
    expectTaken(await chat.remove(a, chat.removal(chat.a, other.id)));
    expect(await newest()).toEqual({ n: 1, id: b64u(other.id) });
  });

  it("of a restarted object goes on from the number it had", async () => {
    const { chat, a } = await ChatPair.open();
    const one = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, one));
    expectTaken(await chat.remove(a, chat.removal(chat.a, one.id)));
    await abortAllDurableObjects();
    const held = (await chat.get(a, "messages")).body.now.removals;
    expect(held).toEqual({ n: 1, id: b64u(one.id) });
    const next = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, next));
    expectTaken(await chat.remove(a, chat.removal(chat.a, next.id)));
    const { removals } = (await chat.get(a, `removals?after=${held.n}`)).body;
    expect(removals).toMatchObject([{ n: 2, seq: 3, id: b64u(next.id) }]);
  });

  it("is refused for the other person's message, one that isn't here, another chat, an older card and a wrong signature", async () => {
    const { chat, a, b } = await ChatPair.open();
    const theirs = chat.message(chat.b);
    await chat.send(b, chat.b, theirs);
    const mine = chat.message(chat.a);
    await chat.send(a, chat.a, mine);
    expectRefused(await chat.remove(a, chat.removal(chat.a, theirs.id)), "bad_removal", { detail: "wrong_account" });
    expectRefused(await chat.remove(a, chat.removal(chat.a, random(16))), "bad_removal", { detail: "unknown_message" });
    // Signed by the person whose message it is, and shown by the other.
    expectRefused(await chat.remove(a, chat.removal(chat.b, theirs.id)), "bad_removal", { detail: "wrong_account" });
    expectRefused(await chat.remove(a, chat.removal(chat.a, mine.id, `d.${b64u(random(32))}`)), "bad_removal", { detail: "wrong_chat" });
    expectRefused(await chat.remove(a, forged(chat.removal(chat.a, mine.id))), "bad_removal", { detail: "bad_signature" });
    const old = chat.removal(chat.a, mine.id);
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    expectRefused(await chat.remove(a, old), "bad_removal", { detail: "unknown_key" });
    expectTaken(await chat.remove(a, chat.removal(chat.a, mine.id)));
  });

  it("before any entry of its person has no card to check it by", async () => {
    const chat = await ChatPair.make();
    const a = await chat.pass(chat.a);
    expectRefused(await chat.remove(a, chat.removal(chat.a, random(16))), "bad_removal", { detail: "unknown_key" });
  });
});

describe.skipIf(testBuild() === undefined)("reading", () => {
  /** Rows as a chat of `n` messages has them, of `size` bytes each: the pages are of the rows, not of what is in them. */
  async function filled(n: number, size: number): Promise<{ readonly chat: ChatPair; readonly a: Awaited<ReturnType<ChatPair["pass"]>> }> {
    const { chat, a } = await ChatPair.open();
    await runInDurableObject(chat.stub, (_object, state) => {
      for (let seq = 2; seq <= n; seq += 1) {
        state.storage.sql.exec(
          "INSERT INTO messages SELECT ?1, 'id' || ?1, sender, rotations, card, ?1, epoch, log, at, ?2, hash, run, zeroblob(?2), NULL, NULL FROM messages WHERE seq = 1",
          seq,
          size,
        );
      }
    });
    return { chat, a };
  }
  const seqs = ({ body }: Awaited<ReturnType<typeof ask>>): readonly number[] => body.messages.map(({ seq }: { seq: number }) => seq);
  const from = (first: number, last: number): readonly number[] => Array.from({ length: last - first + 1 }, (_, at) => first + at);

  it("gives the newest page, and pages before and after a number, each in the order of `seq` and of 100 at most", async () => {
    const { chat, a } = await filled(230, 10);
    expect(seqs(await chat.get(a, "messages"))).toEqual(from(131, 230));
    expect(seqs(await chat.get(a, "messages?before=131"))).toEqual(from(31, 130));
    expect(seqs(await chat.get(a, `messages?before=31&limit=${CHAT_PAGE}`))).toEqual(from(1, 30));
    expect(seqs(await chat.get(a, "messages?after=0"))).toEqual(from(1, 100));
    expect(seqs(await chat.get(a, "messages?after=228"))).toEqual([229, 230]);
    expect(seqs(await chat.get(a, "messages?after=230"))).toEqual([]);
    expect(seqs(await chat.get(a, "messages?limit=2"))).toEqual([229, 230]);
  });

  it("gives removals 100 at most, in the order they were taken, whatever messages they are of", async () => {
    const { chat, a } = await filled(230, 10);
    // Taken back from the newest to the oldest.
    await runInDurableObject(chat.stub, (_object, state) => {
      state.storage.sql.exec("UPDATE messages SET envelope = NULL, removal = x'01', removed = 231 - seq");
    });
    const page = async (after: number) =>
      (await chat.get(a, `removals?after=${after}`)).body.removals.map(({ n, seq }: { n: number; seq: number }) => [n, seq]);
    expect(await page(0)).toEqual(from(1, 100).map((n) => [n, 231 - n]));
    expect(await page(100)).toEqual(from(101, 200).map((n) => [n, 231 - n]));
    expect(await page(200)).toEqual(from(201, 230).map((n) => [n, 231 - n]));
    expect(await page(230)).toEqual([]);
  });

  it("holds a page to 1048576 bytes of envelopes", async () => {
    const { chat, a } = await filled(80, 20_480);
    expect(seqs(await chat.get(a, "messages"))).toEqual(from(30, 80));
    expect(seqs(await chat.get(a, "messages?before=30"))).toEqual(from(1, 29));
  });

  it("refuses a query that isn't exactly these numbers", async () => {
    const { chat, a } = await ChatPair.open();
    for (const query of [
      "before=1&after=1",
      "limit=0",
      "limit=101",
      "after=-1",
      "after=01",
      "after=",
      "after=1&after=2",
      "after=1.5",
      "since=1",
      "after=9999999999999999",
    ]) {
      expectRefused(await chat.get(a, `messages?${query}`), "invalid_request");
    }
    expectRefused(await chat.get(a, "log?before=1"), "invalid_request");
    expectRefused(await chat.get(a, "keys?epoch=1"), "invalid_request");
    for (const query of ["before=1", "limit=1", "after=-1", "after=1&after=2"]) {
      expectRefused(await chat.get(a, `removals?${query}`), "invalid_request");
    }
  });
});

describe.skipIf(testBuild() === undefined)("the bounds of what one person puts in", () => {
  it("are 30 messages at once and then one each 2000 ms, for each person apart", async () => {
    const { chat, a, b } = await ChatPair.open();
    for (let sent = 1; sent < 30; sent += 1) {
      expectTaken(await chat.say(a, chat.a));
    }
    const early = await chat.say(a, chat.a);
    expectRefused(early, "slow_down");
    expect(early.headers.get("retry-after")).toBe("2");
    expectTaken(await chat.say(b, chat.b));
    later(1999);
    expectRefused(await chat.say(a, chat.a), "slow_down");
    later(1);
    expectTaken(await chat.say(a, chat.a));
    expectRefused(await chat.say(a, chat.a), "slow_down");
    // A clock that went back holds nobody until it is where it was.
    later(-3_600_000);
    expectTaken(await chat.say(a, chat.a));
  });

  it("are 3000 messages and 4194304 bytes a day, which begins again at midnight UTC", async () => {
    const { chat, a, b } = await ChatPair.open();
    const day = Math.floor(Date.now() / 86_400_000);
    const spent = (messages: number, bytes: number) =>
      chat.rows("UPDATE members SET day = ?, day_messages = ?, day_bytes = ? WHERE account = ?", day, messages, bytes, chat.a.id);
    await spent(DAY_MESSAGES - 1, 0);
    expectTaken(await chat.say(a, chat.a));
    expectRefused(await chat.say(a, chat.a), "day_full");
    const message = chat.message(chat.a);
    await spent(0, DAY_BYTES - message.envelope.length + 1);
    expectRefused(await chat.send(a, chat.a, message), "day_full");
    await spent(0, DAY_BYTES - message.envelope.length);
    expectTaken(await chat.send(a, chat.a, message));
    expectTaken(await chat.say(b, chat.b));
    await spent(DAY_MESSAGES, DAY_BYTES);
    vi.setSystemTime((day + 1) * 86_400_000 - 1);
    const late = await chat.pass(chat.a);
    expectRefused(await chat.say(late, chat.a), "day_full");
    later(1);
    expectTaken(await chat.say(late, chat.a));
    expect(await chat.rows("SELECT day, day_messages FROM members WHERE account = ?", chat.a.id)).toEqual([{ day: day + 1, day_messages: 1 }]);
  });

  it("are 419430400 bytes of all time for that person alone, a removed message's not counted, and the object's own", async () => {
    const { chat, a, b } = await ChatPair.open();
    const [first, message] = [chat.message(chat.a), chat.message(chat.a, { count: 3 })];
    await chat.send(a, chat.a, first);
    await chat.rows("UPDATE members SET bytes = ? WHERE account = ?", PERSON_BYTES - message.envelope.length + 1, chat.a.id);
    expectRefused(await chat.say(a, chat.a), "chat_full");
    expectTaken(await chat.say(b, chat.b));
    expectTaken(await chat.remove(a, chat.removal(chat.a, first.id)));
    expectTaken(await chat.say(a, chat.a));
    world.chatWorld = { storedBytes: OBJECT_BYTES };
    expectRefused(await chat.say(b, chat.b), "chat_full");
    // An entry and a removal are taken all the same.
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    expectTaken(await chat.remove(a, chat.removal(chat.a, first.id)));
  });

  it("count a key set's bytes as its sender's", async () => {
    const { chat } = await ChatPair.open();
    const [set] = await chat.rows("SELECT length(sealed) AS n FROM keys");
    const [message] = await chat.rows("SELECT size FROM messages");
    const total = Number(set?.n) + Number(message?.size);
    expect(await chat.rows("SELECT bytes, day_bytes FROM members WHERE account = ?", chat.a.id)).toEqual([{ bytes: total, day_bytes: total }]);
  });
});
