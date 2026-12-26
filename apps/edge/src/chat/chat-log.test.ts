// The log of card entries in a chat's own object: who may write what, whose line an entry may carry, and what a lock-out does to a chat
// (docs/specs/chats/v1.md, rules 13 to 19). The two people's own objects are stand-ins that say what a test sets.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_MS } from "../object-limits.ts";
import { testBuild } from "../test-peers.ts";
import { type CheckedLog, DAY_ENTRY_BYTES, DAY_RUNS } from "./chat-rules.ts";
import { type AccountSaid, LINE_FRESH_MS } from "./own-object.ts";
import { ask, atNoon, b64u, ChatPair, ChatPerson, eventually, expectRefused, expectTaken, forged, idOf, later, ownObject, random } from "./test-chat.ts";

beforeEach(atNoon);
afterEach(() => {
  vi.useRealTimers();
});

const WRONG_LINE = { detail: "wrong_line" };
/** The cut of an entry whose account wrote nothing before it. */
const START = { seq: 0, run: new Uint8Array(32) };

/** The running hash after each message, as the chat has them. */
const runsOf = async (chat: ChatPair): Promise<Uint8Array[]> =>
  (await chat.rows("SELECT run FROM messages ORDER BY seq")).map(({ run }) => new Uint8Array(run as ArrayBuffer));

/** How often a person's own object was asked once more, before an entry was refused. */
const askedAgain = async (chat: ChatPair, person: ChatPerson): Promise<number> => (await chat.told(person, "asked")).filter(({ again }) => again).length;

describe.skipIf(testBuild() === undefined)("an entry", () => {
  it("must be the log's next, and a device that isn't learns where the log is", async () => {
    const { chat, a } = await ChatPair.open();
    const at = { n: 2, id: b64u(chat.log.id) };
    chat.a.nextCard();
    for (const place of [{ n: 2 }, { n: 4 }, { prev: random(32) }]) {
      expectRefused(await chat.put(a, chat.a, place), "log_moved", at);
    }
    const entries = chat.entry(chat.a);
    const taken = await chat.putLog(a, entries);
    chat.logged(chat.a, entries);
    expect([taken.status, taken.body]).toEqual([200, { n: 3, id: b64u(chat.log.id) }]);
    // Sent again after its answer was lost: the log has it, and says so.
    expectRefused(await chat.putLog(a, entries), "log_moved", { n: 3, id: b64u(chat.log.id) });
  });

  it("of two devices that write the same place goes in once", async () => {
    const { chat, a, b } = await ChatPair.open();
    chat.a.nextCard();
    chat.b.nextCard();
    const [one, two] = [chat.entry(chat.a), chat.entry(chat.b)];
    const answers = await Promise.all([chat.putLog(a, one), chat.putLog(b, two)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const [won, of] = answers[0]?.status === 200 ? [one, chat.a] : [two, chat.b];
    chat.logged(of, won);
    expectRefused(answers.find(({ status }) => status === 409) as (typeof answers)[0], "log_moved", { n: 3, id: b64u(chat.log.id) });
    expectTaken(await chat.put(of === chat.a ? b : a, chat.otherThan(of)));
  });

  it("is about the pass's own person, or about the other one and brought, and about nobody else", async () => {
    const { chat, a, b } = await ChatPair.open();
    const wrong = { detail: "wrong_account" };
    chat.b.nextCard();
    // Another's `own` entry, by a pass that isn't theirs, and one's own as `brought`.
    expectRefused(await chat.putLog(a, chat.entry(chat.b)), "bad_entry", wrong);
    expectRefused(await chat.putLog(b, chat.entry(chat.b, { by: chat.a })), "bad_entry", wrong);
    // Someone who isn't in this chat: the core can't tell from the entry alone.
    const stranger = await ChatPerson.make();
    expectRefused(await chat.putLog(a, chat.entry(stranger)), "bad_entry", wrong);
    expectRefused(await chat.putLog(a, chat.entry(stranger, { by: chat.a })), "bad_entry", wrong);
    expectTaken(await chat.put(a, chat.b, { by: chat.a }));
  });

  it("of one's own takes the place of a brought one with the same card, once, and asks for no new key set", async () => {
    const { chat, a, b } = await ChatPair.open();
    const start = { cut: START };
    // Its cut may only go back: the bringer named the chat's newest message of that moment.
    expectRefused(await chat.put(b, chat.b), "bad_entry", { detail: "entry_broken" });
    expectTaken(await chat.put(b, chat.b, start));
    expectRefused(await chat.put(b, chat.b, start), "bad_entry", { detail: "entry_broken" });
    // The two linked again: the entry gives another first id for the other person.
    expectTaken(await chat.put(b, chat.b, { ...start, other: chat.a.line[0]?.id ?? random(32) }));
    expectTaken(await chat.say(a, chat.a));
    expect(chat.epoch).toBe(1);
  });

  it("that doesn't check is refused with the core's own code, and changes nothing", async () => {
    const { chat, a } = await ChatPair.open();
    chat.a.nextCard();
    const [good] = chat.entry(chat.a);
    if (good === undefined) {
      throw new Error("no entry");
    }
    expectRefused(await chat.putLog(a, [forged(good)]), "bad_entry", { detail: "bad_signature" });
    expectRefused(await chat.putLog(a, [random(200)]), "bad_entry", { detail: "malformed" });
    expectRefused(await chat.putLog(a, chat.entry(chat.a, { chat: `d.${b64u(random(32))}` })), "bad_entry", { detail: "wrong_chat" });
    // The person's newest card again.
    chat.a.card = { ...chat.a.card, n: 1 };
    expect((await chat.get(a, "log")).body.newest).toEqual({ n: 2, id: b64u(chat.log.id) });
    expectTaken(await chat.putLog(a, [good]));
  });

  it("cuts at a message that is here with the running hash after it, and a brought one at the newest", async () => {
    const { chat, a, b } = await ChatPair.open();
    const first = chat.newest;
    await chat.say(b, chat.b);
    chat.a.nextCard();
    chat.b.nextCard();
    for (const cut of [
      { seq: 1, run: chat.newest.run },
      { seq: 3, run: chat.newest.run },
    ]) {
      expectRefused(await chat.put(a, chat.a, { cut }), "bad_entry", { detail: "wrong_cut" });
    }
    expectTaken(await chat.put(a, chat.a));
    const newest = { seq: 2, run: b64u(chat.newest.run) };
    for (const cut of [first, START]) {
      expectRefused(await chat.put(a, chat.b, { by: chat.a, cut }), "behind", newest);
    }
    expectTaken(await chat.put(a, chat.b, { by: chat.a }));
  });

  it("of one's own leaves out no message of its person's under an earlier card, and says where the chat is", async () => {
    const { chat, a, b } = await ChatPair.open();
    const first = chat.newest;
    expectTaken(await chat.say(b, chat.b));
    expectTaken(await chat.say(a, chat.a));
    const third = chat.newest;
    expectTaken(await chat.say(b, chat.b));
    const newest = { seq: 4, run: b64u(chat.newest.run) };
    chat.a.nextCard();
    for (const cut of [START, first]) {
      expectRefused(await chat.put(a, chat.a, { cut }), "behind", newest);
    }
    // Beside a message it is the same, and nothing of the request stays.
    const beside = { renew: true, entries: chat.entry(chat.a, { cut: first }) };
    expectRefused(await chat.say(a, chat.a, beside), "behind", newest);
    // What comes before it in the order: the log went on, a line nobody vouches for, and another running hash.
    expectRefused(await chat.put(a, chat.a, { cut: first, n: 9 }), "log_moved", { n: 2, id: b64u(chat.log.id) });
    const stranger = chat.a.twin();
    stranger.restate();
    stranger.nextCard();
    expectRefused(await chat.put(a, stranger, { cut: first }), "bad_entry", WRONG_LINE);
    expectRefused(await chat.put(a, chat.a, { cut: { ...first, run: third.run } }), "bad_entry", { detail: "wrong_cut" });
    expect(await chat.rows("SELECT count(*) AS n FROM log")).toEqual([{ n: 2 }]);
    // At the person's newest message it goes in: the other person's after it are theirs, and none of its business.
    expectTaken(await chat.put(a, chat.a, { cut: third }));
  });

  it("counts a message under any card before its own, by the count of lock-outs first", async () => {
    const { chat, a } = await ChatPair.open();
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    // The message was under the card before the last one.
    chat.a.nextCard();
    expectRefused(await chat.put(a, chat.a, { cut: START }), "behind", { seq: 1, run: b64u(chat.newest.run) });
    expectTaken(await chat.put(a, chat.a));
    expectTaken(await chat.say(a, chat.a, { renew: true }));
    // After a lock-out the numbers begin again at 1, and every card of before is an earlier one.
    await chat.a.lockOut();
    await chat.says(chat.a);
    for (const cut of [START, { seq: 1, run: (await runsOf(chat))[0] ?? random(32) }]) {
      expectRefused(await chat.put(a, chat.a, { cut }), "behind", { seq: 2, run: b64u(chat.newest.run) });
    }
    expectTaken(await chat.put(a, chat.a));
  });

  it("may cut below a removed message, one under its own card, and a brought entry's cut", async () => {
    const { chat, a, b } = await ChatPair.open();
    const first = chat.newest;
    const removed = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, removed));
    expectTaken(await chat.say(b, chat.b));
    // The other person brings the next card, at the newest message.
    chat.a.nextCard();
    expectTaken(await chat.put(b, chat.a, { by: chat.b }));
    expectTaken(await chat.say(a, chat.a, { renew: true }));
    const newest = { seq: 4, run: b64u(chat.newest.run) };
    expectRefused(await chat.put(a, chat.a, { cut: first }), "behind", newest);
    expectTaken(await chat.remove(a, chat.removal(chat.a, removed.id)));
    expectTaken(await chat.put(a, chat.a, { cut: first }));
    // Once more for another first id of the other person's, with the cut it had: the messages after it are under this card.
    expectTaken(await chat.put(a, chat.a, { cut: first, other: chat.b.line[0]?.id ?? random(32) }));
  });

  it("goes in 20 times a day about each identity key, a run as one, and again from midnight UTC", async () => {
    const { chat, a, b } = await ChatPair.open();
    for (let runs = 1; runs < DAY_RUNS; runs += 1) {
      chat.a.nextCard();
      expectTaken(await chat.put(a, chat.a));
    }
    chat.a.nextCard();
    expectRefused(await chat.put(a, chat.a), "day_full");
    // Whoever brings it: the bound is of the person it is about.
    expectRefused(await chat.put(b, chat.a, { by: chat.b }), "day_full");
    chat.b.nextCard();
    expectTaken(await chat.put(b, chat.b));
    // Another identity key has a day of its own, so a full day holds up no lock-out.
    const before = chat.a.twin();
    await chat.a.lockOut();
    await chat.says(chat.a);
    expectTaken(await chat.put(a, chat.a));
    expect(before.rotations).toBe(0);
    vi.setSystemTime((Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000);
    const next = await chat.pass(chat.a);
    chat.a.nextCard();
    expectTaken(await chat.put(next, chat.a));
  });

  it("goes in up to 3145728 bytes a day about each identity key", async () => {
    const { chat, a } = await ChatPair.open();
    chat.a.nextCard();
    const entries = chat.entry(chat.a);
    const [stored] = await chat.rows("SELECT total(length(entry)) AS bytes FROM log WHERE account = ?", chat.a.id);
    const room = DAY_ENTRY_BYTES - Number(stored?.bytes) - (entries[0]?.length ?? 0);
    const fill = "INSERT INTO log SELECT 1000 + ?1, x'00', account, rotations, NULL, day, zeroblob(?2) FROM log WHERE n = 1";
    await chat.rows(fill, 1, room + 1);
    expectRefused(await chat.putLog(a, entries), "day_full");
    await chat.rows("DELETE FROM log WHERE n > 1000");
    await chat.rows(fill, 1, room);
    expectTaken(await chat.putLog(a, entries));
  });
});

describe.skipIf(testBuild() === undefined)("a run of entries", () => {
  it("of 192 goes in whole, and a reader never gets the half of it", async () => {
    const chat = await ChatPair.make();
    const [a, b] = [await chat.pass(chat.a), await chat.pass(chat.b)];
    for (let n = 1; n < 192; n += 1) {
      chat.a.restate();
    }
    await chat.says(chat.a);
    const live = await chat.live(b);
    const run = chat.entry(chat.a, { parts: 192 });
    expect(run).toHaveLength(192);
    expectTaken(await chat.putLog(a, run));
    chat.logged(chat.a, run);
    const page = (await chat.get(b, "log")).body;
    expect(page.newest).toEqual({ n: 192, id: b64u(chat.log.id) });
    expect(page.entries).toHaveLength(192);
    expect((await chat.get(b, `log?after=${chat.log.n}`)).body.entries).toEqual([]);
    expect(live.frames.filter(({ type }) => type === "entries").map((frame) => ("entries" in frame ? frame.entries.length : 0))).toEqual([192]);
    // 193 are more than a body takes.
    const more = [...run, ...run.slice(0, 1)];
    expectRefused(await chat.putLog(a, more), "invalid_request");
  });

  it("cut short, or with another beside it, stores nothing", async () => {
    const chat = await ChatPair.make();
    const a = await chat.pass(chat.a);
    chat.a.restate();
    chat.a.restate();
    await chat.says(chat.a);
    const run = chat.entry(chat.a, { parts: 3 });
    const cut = await chat.putLog(a, run.slice(0, 2));
    expect([cut.status, cut.body.error]).toEqual([400, "bad_entry"]);
    expect(await chat.rows("SELECT count(*) AS n FROM log")).toEqual([{ n: 0 }]);
    const last = run.at(-1);
    const beside = chat.entry(chat.b, { by: chat.a, n: 4, prev: last === undefined ? random(32) : idOf(chat.a.phone, last) });
    expectRefused(await chat.putLog(a, [...run, ...beside]), "invalid_request");
    expect(await chat.rows("SELECT count(*) AS n FROM log")).toEqual([{ n: 0 }]);
    expectTaken(await chat.putLog(a, run));
  });

  it("is read whole: a page ends between two runs, and takes one run however long it is", async () => {
    const { chat, a } = await ChatPair.open();
    const add = "INSERT INTO log SELECT ?1, x'00', account, rotations, ?2, day, zeroblob(300000) FROM log WHERE n = 1";
    // Runs of 2, 3 and 5 entries: a card stands beside the last of each.
    for (let n = 3; n <= 12; n += 1) {
      await chat.rows(add, n, [4, 7, 12].includes(n) ? 2 : null);
    }
    const read = async (after: number) => (await chat.get(a, `log?after=${after}`)).body.entries.length;
    expect([await read(2), await read(4), await read(7), await read(12)]).toEqual([2, 3, 5, 0]);
  });

  it("goes in beside a message up to 4 entries, all of it or none", async () => {
    const chat = await ChatPair.make();
    const a = await chat.pass(chat.a);
    const own = chat.entry(chat.a);
    chat.logged(chat.a, own);
    const brought = chat.entry(chat.b, { by: chat.a });
    chat.logged(chat.b, brought);
    const next = chat.set(chat.a);
    // The count is wrong: neither the entries nor the set stay.
    expectRefused(await chat.say(a, chat.a, { ...next, count: 2, entries: [...own, ...brought] }), "out_of_step", { count: 0, hash: b64u(new Uint8Array(32)) });
    expect(await chat.rows("SELECT (SELECT count(*) FROM log) + (SELECT count(*) FROM keys) AS n")).toEqual([{ n: 0 }]);
    expectTaken(await chat.say(a, chat.a, { ...next, entries: [...own, ...brought] }));
    expect((await chat.get(a, "log")).body.entries).toEqual([...own, ...brought].map(b64u));
  });
});

describe.skipIf(testBuild() === undefined)("whose line an entry may carry", () => {
  it("is the one the person's own object tells: it is asked once more, and the entry is refused by a first statement of another line", async () => {
    const { chat, a } = await ChatPair.open();
    chat.a.nextCard();
    expect(await askedAgain(chat, chat.a)).toBe(0);
    // What the own object says is what the chat holds: nothing to ask.
    expectTaken(await chat.put(a, chat.a));
    expect(await askedAgain(chat, chat.a)).toBe(0);
    // Its line started over since, by its own word: the old line's next entry is refused, once the chat asked.
    await chat.says(chat.a, (await ChatPerson.make()).said);
    chat.a.restate();
    chat.a.nextCard();
    expectRefused(await chat.put(a, chat.a), "bad_entry", WRONG_LINE);
    expect(await askedAgain(chat, chat.a)).toBe(1);
  });

  it("with no answer when it is asked once more, the entry waits: `unavailable`, and nothing is stored", async () => {
    const { chat, a } = await ChatPair.open();
    chat.a.restate();
    chat.a.nextCard();
    await ownObject(chat.a).fails(true);
    expectRefused(await chat.put(a, chat.a), "unavailable");
    await ownObject(chat.a).fails(false);
    expectRefused(await chat.put(a, chat.a), "bad_entry", WRONG_LINE);
    await chat.says(chat.a);
    expectTaken(await chat.put(a, chat.a));
  });

  it("and while it is asked everything else goes on: a pass that ends meanwhile puts nothing in, and another entry takes the place", async () => {
    const { chat, a, b } = await ChatPair.open();
    const other = await chat.pass(chat.a);
    chat.a.restate();
    chat.a.nextCard();
    await chat.says(chat.a);
    await ownObject(chat.a).holds("all");
    const entries = chat.entry(chat.a);
    const asking = [chat.putLog(a, entries), chat.putLog(other, entries)];
    await eventually(async () => expect(await askedAgain(chat, chat.a)).toBe(1));
    await chat.api.endPasses({ account: chat.a.id, device: a.device });
    chat.b.nextCard();
    expectTaken(await chat.put(b, chat.b));
    await ownObject(chat.a).holds("none");
    const [ended, overtaken] = await Promise.all(asking);
    expect([ended?.body, overtaken?.body]).toEqual([{ error: "no_pass" }, { error: "log_moved", n: 3, id: b64u(chat.log.id) }]);
    expect(await chat.rows("SELECT count(*) AS n FROM log")).toEqual([{ n: 3 }]);
    // Both waited for the one ask.
    expect(await askedAgain(chat, chat.a)).toBe(1);
  });

  it("made up by the other person makes one ask in 10000 ms, however many entries bring it; an own one is asked about each time", async () => {
    const { chat, a, b } = await ChatPair.open();
    const madeUp = chat.a.twin();
    madeUp.restate();
    madeUp.nextCard();
    const bring = async (times: number) => {
      for (const answer of await Promise.all(Array.from({ length: times }, () => chat.put(b, madeUp, { by: chat.b })))) {
        expectRefused(answer, "bad_entry", WRONG_LINE);
      }
      return await askedAgain(chat, chat.a);
    };
    // The own object answered a moment ago, when the chat was made.
    expect(await bring(1)).toBe(0);
    later(LINE_FRESH_MS);
    expect([await bring(5), await bring(1)]).toEqual([1, 1]);
    later(LINE_FRESH_MS - 1);
    expect(await bring(1)).toBe(1);
    later(1);
    expect(await bring(1)).toBe(2);
    // A clock that went back holds nothing up for longer.
    later(-60_000);
    expect(await bring(1)).toBe(3);
    for (const asked of [4, 5]) {
      expectRefused(await chat.put(a, madeUp), "bad_entry", WRONG_LINE);
      expect(await askedAgain(chat, chat.a)).toBe(asked);
    }
    // The true card goes in all the same: by a notice at once, and otherwise by the first ask after that time.
    chat.a.restate(Date.now() - 100);
    chat.a.nextCard();
    await chat.says(chat.a);
    expectRefused(await chat.put(b, chat.a, { by: chat.b }), "bad_entry", WRONG_LINE);
    later(LINE_FRESH_MS);
    expectTaken(await chat.put(b, chat.a, { by: chat.b }));
  });

  it("while it fails, is asked once in 10000 ms for what the other person brings, and the entry waits: `unavailable`; an own one asks each time", async () => {
    const { chat, a, b } = await ChatPair.open();
    chat.a.restate();
    chat.a.nextCard();
    await chat.says(chat.a);
    await ownObject(chat.a).fails(true);
    const bring = async () => {
      expectRefused(await chat.put(b, chat.a, { by: chat.b }), "unavailable");
      return await ownObject(chat.a).failed();
    };
    later(LINE_FRESH_MS);
    expect([await bring(), await bring(), await bring()]).toEqual([1, 1, 1]);
    later(LINE_FRESH_MS - 1);
    expect(await bring()).toBe(1);
    later(1);
    expect(await bring()).toBe(2);
    later(-60_000);
    expect(await bring()).toBe(3);
    for (const failed of [4, 5]) {
      expectRefused(await chat.put(a, chat.a), "unavailable");
      expect(await ownObject(chat.a).failed()).toBe(failed);
    }
    // Once it answers again, the time of the failed ask still holds the next one back, and no longer than that.
    await ownObject(chat.a).fails(false);
    expect(await bring()).toBe(5);
    later(LINE_FRESH_MS);
    expectTaken(await chat.put(b, chat.a, { by: chat.b }));
  });

  it("follows no answer that comes once the chat stopped waiting for it: an older one never takes a newer one's place", async () => {
    const { chat, a } = await ChatPair.open();
    const old = chat.a.twin();
    old.restate();
    old.nextCard();
    await ownObject(chat.a).holds("all");
    const clock = setTimeout;
    const short = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation(((work: () => void, ms?: number) => clock(work, ms === CHAT_MS ? 100 : ms)) as typeof setTimeout);
    expectRefused(await chat.put(a, old), "unavailable");
    short.mockRestore();
    chat.a.startOver();
    await chat.says(chat.a);
    await ownObject(chat.a).holds("earlier");
    expectTaken(await chat.put(a, chat.a));
    expect(await askedAgain(chat, chat.a)).toBe(2);
    await ownObject(chat.a).holds("none");
    await eventually(async () => expect(await ownObject(chat.a).held()).toBe(0));
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    expect(await askedAgain(chat, chat.a)).toBe(2);
  });

  it("is told of no statement: nothing gets in, until the own object has the backend's answer", async () => {
    const chat = new ChatPair(await ChatPerson.make(), await ChatPerson.make());
    const { first, tip: _tip, ...rest } = chat.a.said;
    await chat.says(chat.a, rest);
    await chat.says(chat.b);
    const a = await chat.pass(chat.a);
    expectRefused(await chat.put(a, chat.a), "bad_entry", WRONG_LINE);
    await chat.says(chat.a, { ...rest, ...(first === undefined ? {} : { first }) });
    expectRefused(await chat.put(a, chat.a), "bad_entry", WRONG_LINE);
    await chat.says(chat.a);
    expectTaken(await chat.put(a, chat.a));
  });

  it("ends at the statement told: one that stops before it, one past it and another of its number are refused, each once asked", async () => {
    const { chat, a } = await ChatPair.open();
    const [behind, past, beside] = [chat.a.twin(), chat.a.twin(), chat.a.twin()];
    chat.a.restate();
    await chat.says(chat.a);
    behind.nextCard();
    past.restate(Date.now() - 100);
    past.restate(Date.now() - 50);
    past.nextCard();
    beside.restate(Date.now() - 100);
    beside.nextCard();
    // The chat hasn't heard of the new statement yet: the first one past the line it holds makes it ask, and from then on it knows.
    for (const wrong of [past, beside, behind]) {
      expectRefused(await chat.put(a, wrong), "bad_entry", WRONG_LINE);
    }
    expect(await askedAgain(chat, chat.a)).toBe(3);
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
  });

  it("is asked of the entry's own person alone: what the other's own object says holds nothing up", async () => {
    const { chat, a } = await ChatPair.open();
    const other = await ChatPerson.make();
    await chat.says(chat.b, other.said);
    await ownObject(chat.b).fails(true);
    chat.a.nextCard();
    expectTaken(await chat.put(a, chat.a));
    expect(await askedAgain(chat, chat.b)).toBe(0);
  });
});

describe.skipIf(testBuild() === undefined)("a phone that is being locked out", () => {
  /** The person locks `thief` out. It has everything of theirs up to there, and a pass that still reads. */
  async function lockingOut() {
    const { chat, a, b } = await ChatPair.open();
    const thief = chat.a.twin();
    const before = chat.a.said;
    await thief.lockOut();
    await chat.a.lockOut();
    return { chat, a, b, thief, before, after: chat.a.said };
  }

  it("gets no handoff of its own in before the person's own object has the new head", async () => {
    const { chat, a, b, thief, before } = await lockingOut();
    await chat.says(chat.a, before);
    expectRefused(await chat.put(a, thief), "bad_entry", WRONG_LINE);
    // Nor when the other person brings it, by the answer that just came or by the next.
    for (const asked of [1, 2]) {
      expectRefused(await chat.put(b, thief, { by: chat.b }), "bad_entry", WRONG_LINE);
      expect(await askedAgain(chat, chat.a)).toBe(asked);
      later(LINE_FRESH_MS);
    }
    expect((await chat.get(a, "log")).body.newest.n).toBe(2);
  });

  it("nor once it has the head and not yet the backend's answer: then neither handoff gets in, and nothing is sent", async () => {
    const { chat, a, b, thief, before, after } = await lockingOut();
    const { tip: _tip, ...none } = before;
    // The own object goes on telling the newest statement it was answered, or none at all.
    for (const said of [
      { ...before, rotations: 1 },
      { ...none, rotations: 1 },
    ] satisfies AccountSaid[]) {
      await chat.says(chat.a, said);
      await chat.api.tellLine({ account: chat.a.id, ...said });
      expectRefused(await chat.put(a, thief), "bad_entry", WRONG_LINE);
      expectRefused(await chat.put(a, chat.a), "bad_entry", WRONG_LINE);
      expectRefused(await chat.say(a, chat.a), "card_needed");
      expectRefused(await chat.say(b, chat.b), "waiting");
    }
    await chat.says(chat.a, after);
    await chat.api.tellLine({ account: chat.a.id, ...after });
    expectRefused(await chat.put(a, thief), "bad_entry", WRONG_LINE);
    expectTaken(await chat.put(a, chat.a));
    expectTaken(await chat.say(b, chat.b, { renew: true }));
  });

  it("nor another card of its old line, which ends where the own object says and counts one lock-out too few", async () => {
    const { chat, a, b } = await ChatPair.open();
    const thief = chat.a.twin();
    await chat.says(chat.a, { ...chat.a.said, rotations: 1 });
    await chat.api.tellLine({ account: chat.a.id, rotations: 1 });
    thief.nextCard();
    expectRefused(await chat.put(a, thief), "bad_entry", WRONG_LINE);
    expectRefused(await chat.put(b, thief, { by: chat.b }), "bad_entry", WRONG_LINE);
    expect((await chat.get(a, "log")).body.newest.n).toBe(2);
  });

  it("nor in the moment before the chat has heard: what goes past the line it holds is asked about first", async () => {
    const { chat, a, thief, after } = await lockingOut();
    await chat.says(chat.a, after);
    expect((await chat.get(a, "messages")).body.now.state).toBeNull();
    expectRefused(await chat.put(a, thief), "bad_entry", WRONG_LINE);
    // What it learned by asking stops the chat, though no notice came yet.
    expect((await chat.get(a, "messages")).body.now.state).toBe("card_needed");
    expectTaken(await chat.put(a, chat.a));
  });

  it("nor a false statement that locks nobody out, which would leave the chat stuck at the next lock-out", async () => {
    const { chat, a, b } = await ChatPair.open();
    const thief = chat.a.twin();
    thief.restate(Date.now() - 100);
    thief.nextCard();
    expectRefused(await chat.put(a, thief), "bad_entry", WRONG_LINE);
    expectRefused(await chat.put(b, thief, { by: chat.b }), "bad_entry", WRONG_LINE);
    await chat.a.lockOut();
    await chat.says(chat.a);
    expectTaken(await chat.put(a, chat.a));
    expectTaken(await chat.say(a, chat.a, { renew: true }));
  });

  it("sends nothing by its old card once the new one is in, and removes nothing either", async () => {
    const { chat, a } = await ChatPair.open();
    const message = chat.message(chat.a);
    expectTaken(await chat.send(a, chat.a, message));
    const old = chat.a.twin();
    await chat.a.lockOut();
    await chat.says(chat.a);
    expectTaken(await chat.put(a, chat.a));
    expectRefused(await chat.say(a, old), "old_card");
    expectRefused(await chat.remove(a, chat.removal(old, message.id)), "bad_removal", { detail: "unknown_key" });
    expectTaken(await chat.remove(a, chat.removal(chat.a, message.id)));
  });
});

describe.skipIf(testBuild() === undefined)("what the chat keeps of a line", () => {
  it("is the highest count, and the highest statement of one line: an older notice and a notice of another line change nothing", async () => {
    const { chat, a } = await ChatPair.open();
    const line = async () => (await chat.rows("SELECT rotations, tip_n FROM members WHERE account = ?", chat.a.id))[0];
    const before = chat.a.said;
    await chat.a.lockOut();
    await chat.a.lockOut();
    expect(await chat.api.tellLine({ account: chat.a.id, ...chat.a.said })).toEqual({ ok: true });
    expect(await line()).toEqual({ rotations: 2, tip_n: 2 });
    for (const late of [before, { rotations: 1 }, { ...before, rotations: 1 }, { ...(await ChatPerson.make()).said, rotations: 0 }]) {
      expect(await chat.api.tellLine({ account: chat.a.id, ...late })).toEqual({ ok: true });
      expect(await line()).toEqual({ rotations: 2, tip_n: 2 });
    }
    // Told, so nothing is asked again.
    expectTaken(await chat.put(a, chat.a));
    expect(await askedAgain(chat, chat.a)).toBe(0);
  });

  it("waits for the second lock-out's card when that came before the first one's entry was in", async () => {
    const { chat, a, b } = await ChatPair.open();
    await chat.a.lockOut();
    const first = chat.a.twin();
    await chat.says(chat.a);
    await chat.api.tellLine({ account: chat.a.id, ...chat.a.said });
    await chat.a.lockOut();
    await chat.says(chat.a);
    await chat.api.tellLine({ account: chat.a.id, ...chat.a.said });
    expectRefused(await chat.put(a, first), "bad_entry", WRONG_LINE);
    expectRefused(await chat.say(b, chat.b), "waiting");
    // The other person may bring the card that ends the wait, and both lock-outs are in its one entry.
    expectTaken(await chat.put(b, chat.a, { by: chat.b }));
    expectTaken(await chat.say(b, chat.b, { renew: true }));
    // A notice that comes late, after the entry it asks for, stops nothing.
    await chat.api.tellLine({ account: chat.a.id, ...first.said });
    expectTaken(await chat.say(a, chat.a));
  });

  it("follows a line started over only by an answer it asked for, and takes it with the next card", async () => {
    const { chat, a } = await ChatPair.open();
    const old = chat.a.twin();
    chat.a.startOver();
    await chat.api.tellLine({ account: chat.a.id, ...chat.a.said });
    const kept = async () => (await chat.rows("SELECT first FROM members WHERE account = ?", chat.a.id))[0]?.first as ArrayBuffer;
    expect(new Uint8Array(await kept())).toEqual(old.said.first);
    await chat.says(chat.a);
    // With the card the account had before, the new beginning is refused.
    const { card } = chat.a;
    chat.a.card = old.card;
    expectRefused(await chat.put(a, chat.a), "bad_entry", { detail: "entry_broken" });
    chat.a.card = card;
    expectTaken(await chat.put(a, chat.a));
    expect(await askedAgain(chat, chat.a)).toBe(1);
    expect(new Uint8Array(await kept())).toEqual(chat.a.said.first);
    // What is kept of the checked log: both lines, each vouched for to its end, and no card but the newest.
    const log = await runInDurableObject(chat.stub, (_chat, { storage }) => storage.kv.get<CheckedLog>("checked-log"));
    const person = log?.log.accounts.find(({ account }) => b64u(account) === chat.a.id);
    expect(person?.lines.map((line) => [line.ids.length, line.held, "cards" in line && line.cards.length])).toEqual([
      [32, 0, 0],
      [32, 0, 1],
    ]);
    // The old line is over: a late notice of it, and an entry of it, change nothing.
    await chat.api.tellLine({ account: chat.a.id, ...old.said });
    old.nextCard();
    old.nextCard();
    const late = await chat.put(a, old);
    expect([late.status, late.body.error]).toEqual([400, "bad_entry"]);
  });
});

describe.skipIf(testBuild() === undefined)("a restart", () => {
  it("between two entries loses neither the log nor what was told", async () => {
    const { chat, a, b } = await ChatPair.open();
    await chat.a.lockOut();
    await chat.says(chat.a);
    await chat.api.tellLine({ account: chat.a.id, ...chat.a.said });
    await abortAllDurableObjects();
    expectRefused(await chat.say(b, chat.b), "waiting");
    expectTaken(await chat.put(a, chat.a));
    await abortAllDurableObjects();
    chat.b.nextCard();
    expectTaken(await chat.put(b, chat.b));
    later(1000);
    expectTaken(await chat.say(b, chat.b, { renew: true }));
    expect((await ask(chat.chat, "GET", "log?after=2", { pass: a.bytes })).body.entries).toHaveLength(2);
  });
});
