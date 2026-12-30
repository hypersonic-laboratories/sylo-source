// A group's member log and its key sets in workerd, case by case, as the chats spec's Vectors section lists them for the object's tests (docs/specs/chats/v1.md,
// rules 39 to 47 and 52): bodies whole or not at all, who may sign what, invites at the bound and past their 30 days, a lock-out's note and the set that takes its
// person back, and the marks.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testBuild, vector } from "../test-peers.ts";
import { INVITE_MS } from "./group-rules.ts";
import { LINE_FRESH_MS } from "./own-object.ts";
import { atNoon, b64u, ChatPerson, eventually, expectRefused, expectTaken, later, ownObject, random, zero } from "./test-chat.ts";
import { entryIdOf, GroupChat, type GroupPass } from "./test-group.ts";

beforeEach(atNoon);
afterEach(() => {
  vi.useRealTimers();
});

function person(group: GroupChat, at: number): ChatPerson {
  const found = group.people[at];
  if (found === undefined) {
    throw new Error(`no person ${at}`);
  }
  return found;
}

function passOf(passes: readonly GroupPass[], at: number): GroupPass {
  const found = passes[at];
  if (found === undefined) {
    throw new Error(`no pass ${at}`);
  }
  return found;
}

/** A person who isn't one of the group's yet, whose own object answers. */
async function newcomer(group: GroupChat): Promise<ChatPerson> {
  const someone = await ChatPerson.make();
  await group.says(someone);
  (group.people as ChatPerson[]).push(someone);
  return someone;
}

describe.skipIf(testBuild() === undefined)("a group begun", () => {
  it("without its card entry, its `make` or its set is refused, and nothing is kept of it", async () => {
    const group = await GroupChat.make(1);
    const ana = person(group, 0);
    const pass = await group.pass(ana, { make: true });
    const card = group.card(ana, 1, zero());
    const make = group.member(ana, "make", { n: 2, prev: entryIdOf(ana, card), named: random(32), ...group.self(ana, 2) });
    const set = group.set(ana, { epoch: 1, to: [ana], log: { n: 2, id: entryIdOf(ana, make) } });
    expectRefused(await group.putLog(pass, [make], set.set), "invalid_request");
    expectRefused(await group.putLog(pass, [card, make]), "invalid_request");
    expectRefused(await group.putLog(pass, [card], set.set), "invalid_request");
    expectRefused(await group.putLog(pass, [card]), "bad_entry", { detail: "entry_broken" });
    expect(await group.rows("SELECT n FROM log")).toEqual([]);
    expectTaken(await group.putLog(pass, [card, make], set.set));
  });
});

describe.skipIf(testBuild() === undefined)("who may sign what", () => {
  it("is an admin alone for an invite, a remove, an admin and a rename", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const cy = await newcomer(group);
    const benPass = passOf(passes, 1);
    expectRefused(await group.invite(benPass, ben, cy), "bad_entry", { detail: "not_allowed" });
    expectRefused(await group.entry(benPass, ben, "admin", { of: person(group, 2).account }), "bad_entry", { detail: "not_allowed" });
    const remove = group.member(ben, "remove", { of: ana.account });
    expectRefused(
      await group.putLog(benPass, [remove], group.set(ben, { to: [ben, person(group, 2)], log: { n: group.log.n + 1, id: entryIdOf(ben, remove) } }).set),
      "bad_entry",
      {
        detail: "not_allowed",
      },
    );
    const rename = group.member(ben, "rename", { named: random(32) });
    expectRefused(await group.putLog(benPass, [rename], group.set(ben, { log: { n: group.log.n + 1, id: entryIdOf(ben, rename) } }).set), "bad_entry", {
      detail: "not_allowed",
    });
  });

  it("takes an invite without the `brought` card its person needs as broken", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectRefused(await group.invite(pass, ana, ben, { bring: false }), "bad_entry", { detail: "entry_broken" });
  });

  it("takes a `join` alone from someone who left and is invited again, whose own entry has their newest card, and refuses a `name` under an older epoch", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.join(await group.pass(ben), ben));
    expectTaken(await group.entry(await group.pass(ben), ben, "leave"));
    expectTaken(await group.invite(pass, ana, ben, { bring: false }));
    // another own entry with that card would be entry_broken (the crypto objects spec, rule 381): the join is one entry alone (rule 39)
    expectTaken(await group.entry(await group.pass(ben), ben, "join", group.self(ben, group.log.n + 1)));
    expectTaken(await group.say(pass, ana, { renew: true }));
    expectRefused(await group.entry(pass, ana, "name", { epoch: 1, ...group.self(ana, group.log.n + 1) }), "bad_entry", { detail: "old_set" });
  });
});

describe.skipIf(testBuild() === undefined)("a `join` alone", () => {
  it("is taken right after a first invite too, its card brought: the object keeps no word of whether a card came brought (rule 42)", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.entry(await group.pass(ben), ben, "join", group.self(ben, group.log.n + 1)));
  });

  it("past its invite's 30 days is not_allowed, with a set is invalid_request, and under another account's pass is wrong_account", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    const bens = await group.pass(ben);
    expectRefused(await group.entry(bens, ben, "join", group.self(ben, group.log.n + 1), group.set(ben)), "invalid_request");
    expectRefused(await group.entry(pass, ben, "join", group.self(ben, group.log.n + 1)), "bad_entry", { detail: "wrong_account" });
    // a pass taken just before the invite ends, and a join signed after it
    later(INVITE_MS - 120_000);
    const late = await group.pass(ben);
    later(180_000);
    expectRefused(await group.entry(late, ben, "join", group.self(ben, group.log.n + 1)), "bad_entry", { detail: "not_allowed" });
  });
});

describe.skipIf(testBuild() === undefined)("invites", () => {
  it("count with the members to 20: the 20th person is invited, the 21st is `group_full`", async () => {
    const group = await GroupChat.make(1);
    const ana = person(group, 0);
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    for (let invited = 1; invited < 20; invited += 1) {
      expectTaken(await group.invite(pass, ana, await newcomer(group)));
    }
    expectRefused(await group.invite(pass, ana, await newcomer(group)), "bad_entry", { detail: "group_full" });
  });

  it("past 30 days take no `join`, and the same person may be invited again", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectTaken(await group.begin(await group.pass(ana, { make: true }), ana));
    expectTaken(await group.invite(await group.pass(ana), ana, ben));
    later(INVITE_MS - 120_000);
    const invited = await group.pass(ben);
    later(180_000);
    expectRefused(await group.join(invited, ben), "bad_entry", { detail: "not_allowed" });
    expectTaken(await group.invite(await group.pass(ana), ana, ben, { bring: false }));
    expectTaken(await group.join(await group.pass(ben), ben));
  });

  it("stay open when every admin is gone, and their person may still join, though nobody can invite", async () => {
    const group = await GroupChat.make(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.join(await group.pass(ben), ben));
    expectTaken(await group.invite(pass, ana, cy));
    expect(await group.api.tellGone({ account: ana.id })).toEqual({ ok: true });
    group.members = [ben];
    const dan = await newcomer(group);
    expectRefused(await group.invite(await group.pass(ben), ben, dan), "bad_entry", { detail: "not_allowed" });
    expectTaken(await group.join(await group.pass(cy), cy));
  });
});

describe.skipIf(testBuild() === undefined)("the last admin", () => {
  it("may leave alone: nobody is held in a group", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const ana = person(group, 0);
    expectTaken(await group.entry(passOf(passes, 0), ana, "leave"));
  });
});

describe.skipIf(testBuild() === undefined)("a closed group", () => {
  it("takes a `decline`, a `remove` of an invite and a card entry, and no message", async () => {
    const group = await GroupChat.make(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.invite(pass, ana, cy));
    expect(await group.api.closeGroup()).toEqual({ ok: true });
    expectTaken(await group.entry(await group.pass(ben), ben, "decline"));
    expectTaken(await group.entry(pass, ana, "remove", { of: cy.account }));
    ana.nextCard();
    const card = group.card(ana, group.log.n + 1, group.log.id);
    expectTaken(await group.put(pass, [{ entry: card, by: ana, card: ana }]));
    expectRefused(await group.say(pass, ana), "closed");
  });
});

describe.skipIf(testBuild() === undefined)("a lock-out's note", () => {
  /** A group of three whose second person locked a device out: `old` is the phone that was, with the card the log still has of them. */
  async function lockedOut(): Promise<{ readonly group: GroupChat; readonly passes: GroupPass[]; readonly carried: number; readonly old: ChatPerson }> {
    const { group, passes } = await GroupChat.joined(3);
    expectTaken(await group.say(passOf(passes, 0), person(group, 0), { renew: true }));
    const ben = person(group, 1);
    const carried = ben.line.length;
    const old = ben.twin();
    await ben.lockOut();
    await group.says(ben);
    return { group, passes, carried, old };
  }

  async function tell(group: GroupChat, who: ChatPerson): Promise<void> {
    const { gone: _gone, paused: _paused, head: _head, ...line } = who.said;
    expect(await group.api.tellLine({ account: who.id, ...line })).toEqual({ ok: true });
  }

  it("ends the wait at once when the own object can't read the statements", async () => {
    const { group, passes } = await lockedOut();
    const [ana, ben] = [person(group, 0), person(group, 1)];
    await group.notes(ben, { none: true });
    await tell(group, ben);
    await eventually(async () => expect(await group.rows("SELECT no_note FROM people WHERE account = ?", ben.id)).toEqual([{ no_note: 1 }]));
    expectTaken(await group.say(passOf(passes, 0), ana));
    expectRefused(await group.say(passOf(passes, 1), ben), "card_needed");
  });

  it("is dropped when it doesn't go on from the log's last statement, and the group waits on", async () => {
    const { group, passes } = await lockedOut();
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const twin = await ChatPerson.make();
    await twin.lockOut();
    await group.notes(ben, { statements: twin.line.map(({ bytes }) => bytes) });
    await tell(group, ben);
    await eventually(async () => expect(await group.told(ben, "note")).toHaveLength(1));
    expect((await group.get(passOf(passes, 0), "notes")).body.notes).toEqual([]);
    expectRefused(await group.say(passOf(passes, 0), ana), "waiting");
  });

  it("leaves its person out of the next set; then their member entries are void, and their new card makes a set due that takes them back", async () => {
    const { group, passes, carried, old } = await lockedOut();
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    await group.notes(ben, { statements: ben.line.slice(carried).map(({ bytes }) => bytes) });
    await tell(group, ben);
    await eventually(async () => expect((await group.get(passOf(passes, 0), "notes")).body.notes).toHaveLength(1));
    // With no note there is nobody to leave out.
    expectRefused(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, cy] } }), "bad_set", { detail: "wrong_members" });
    // Once a note is held, no set is taken that is sealed to the card from before it (rule 44, step 3), and that card signs no member entry, whichever set is
    // newest.
    expectRefused(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, old, cy] } }), "old_set");
    expectRefused(await group.entry(await group.pass(ben), old, "name", { epoch: group.epoch, ...group.self(old, group.log.n + 1) }), "bad_entry", {
      detail: "card_void",
    });
    const last = ben.line.at(-1);
    if (last === undefined) {
      throw new Error("no statement");
    }
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, cy], out: [{ account: ben.account, n: last.n, id: last.id }] } }));
    const leftOut = group.epoch;
    const benPass = await group.pass(ben);
    // Signed under the card the log has, the old phone's: a set left its person out on a note, and their new card isn't in.
    expectRefused(await group.entry(benPass, old, "name", { epoch: group.epoch, ...group.self(old, group.log.n + 1) }), "bad_entry", { detail: "card_void" });
    const card = group.card(ben, group.log.n + 1, group.log.id, { cut: { seq: 0, run: zero() } });
    expectTaken(await group.put(benPass, [{ entry: card, by: ben, card: ben }]));
    expectRefused(await group.say(passOf(passes, 0), ana), "old_set");
    const beforeInvite = { renew: true, set: { missed: [{ account: ben.account, epoch: 1 }] } };
    expectRefused(await group.say(passOf(passes, 0), ana, beforeInvite), "bad_set", { detail: "wrong_members" });
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, set: { missed: [{ account: ben.account, epoch: leftOut }] } }));
  });
});

describe.skipIf(testBuild() === undefined)("a word that an epoch is lacking, from someone left out", () => {
  it("isn't taken or spent while the newest set leaves them out, and counts once a set takes them back (rule 45)", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    const carried = ben.line.length;
    await ben.lockOut();
    await group.says(ben);
    await group.notes(ben, { statements: ben.line.slice(carried).map(({ bytes }) => bytes) });
    const { gone: _gone, paused: _paused, head: _head, ...line } = ben.said;
    expect(await group.api.tellLine({ account: ben.id, ...line })).toEqual({ ok: true });
    await eventually(async () => expect((await group.get(passOf(passes, 0), "notes")).body.notes).toHaveLength(1));
    const last = ben.line.at(-1);
    if (last === undefined) {
      throw new Error("no statement");
    }
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, cy], out: [{ account: ben.account, n: last.n, id: last.id }] } }));
    const leftOut = group.epoch;
    const benPass = await group.pass(ben);
    const lacked = async () => await group.rows("SELECT epoch FROM lacked WHERE account = ?", ben.id);
    // out: nobody can hand Ben that epoch yet, so the word isn't taken, and isn't spent
    expectRefused(await group.post(benPass, "unopened", { epoch: leftOut }), "not_due");
    // a member who isn't out is heard as ever
    expect((await group.post(passOf(passes, 2), "unopened", { epoch: leftOut })).status).toBe(200);
    expect(await group.rows("SELECT epoch FROM lacked WHERE account = ?", cy.id)).toEqual([{ epoch: leftOut }]);
    const card = group.card(ben, group.log.n + 1, group.log.id, { cut: { seq: 0, run: zero() } });
    expectTaken(await group.put(benPass, [{ entry: card, by: ben, card: ben }]));
    // the new card is in, but the newest set still leaves Ben out
    expectRefused(await group.post(benPass, "unopened", { epoch: leftOut }), "not_due");
    expect(await lacked()).toEqual([]);
    // Ben writes first: the set takes Ben back and hands nothing, as Ben holds no secret of the epoch Ben was out of
    expectTaken(await group.say(benPass, ben, { renew: true }));
    expect((await group.post(benPass, "unopened", { epoch: leftOut })).status).toBe(200);
    expect(await lacked()).toEqual([{ epoch: leftOut }]);
    // so the next set is due once more, from a member who holds that secret and hands it on
    expectRefused(await group.say(passOf(passes, 0), ana), "old_set");
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, set: { missed: [{ account: ben.account, epoch: leftOut }] } }));
    expectRefused(await group.post(benPass, "unopened", { epoch: leftOut }), "not_due");
  });
});

describe.skipIf(testBuild() === undefined)("a line started over", () => {
  it("comes in no `own` entry, and only after a `remove` with an invite that brings that line's card", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    ben.startOver();
    await group.says(ben);
    const benPass = await group.pass(ben);
    expectRefused(await group.put(benPass, [{ entry: group.card(ben, group.log.n + 1, group.log.id), by: ben, card: ben }]), "bad_entry", {
      detail: "contact_mismatch",
    });
    const remove = group.member(ana, "remove", { of: ben.account });
    const set = group.set(ana, { to: [ana], log: { n: group.log.n + 1, id: entryIdOf(ana, remove) } });
    expectTaken(await group.put(passOf(passes, 0), [{ entry: remove, by: ana }], set));
    group.members = [ana];
    expectRefused(await group.invite(passOf(passes, 0), ana, ben, { bring: false }), "bad_entry", { detail: "entry_broken" });
    // The chat heard ben's own object a moment ago, on the line before: an entry another brings asks it again only 10000 ms on (rule 13).
    expectRefused(await group.invite(passOf(passes, 0), ana, ben, { bring: true }), "bad_entry", { detail: "wrong_line" });
    later(LINE_FRESH_MS);
    expectTaken(await group.invite(await group.pass(ana), ana, ben, { bring: true }));
  });
});

describe.skipIf(testBuild() === undefined)("a line started over, in one body", () => {
  it("takes `remove`, then an `invite` of the same person with the new line's card, with the set", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    ben.startOver();
    await group.says(ben);
    later(LINE_FRESH_MS);
    const pass = await group.pass(ana);
    const n = group.log.n + 1;
    const remove = group.member(ana, "remove", { of: ben.account });
    const invite = group.member(ana, "invite", {
      n: n + 1,
      prev: entryIdOf(ana, remove),
      of: ben.account,
      first: ben.line[0]?.id ?? zero(),
      box: group.box(ana, ben, n + 1),
      epoch: group.epoch,
    });
    const brought = group.card(ben, n + 2, entryIdOf(ana, invite), { by: ana });
    const set = group.set(ana, { to: [ana, cy], log: { n: n + 2, id: entryIdOf(ana, brought) } });
    expectRefused(await group.putLog(pass, [remove, invite, brought]), "invalid_request");
    const other = group.member(ana, "invite", {
      n: n + 1,
      prev: entryIdOf(ana, remove),
      of: cy.account,
      first: cy.line[0]?.id ?? zero(),
      box: group.box(ana, cy, n + 1),
      epoch: group.epoch,
    });
    expectRefused(await group.putLog(pass, [remove, other, brought], set.set), "invalid_request");
    expectTaken(await group.putLog(pass, [remove, invite, brought], set.set));
    expect(await group.placed(ben)).toEqual({ ok: true });
  });
});

describe.skipIf(testBuild() === undefined)("the end of a group", () => {
  it("tells the last member who leaves, and each open invite as ended, before it is wiped", async () => {
    const group = await GroupChat.make(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.invite(pass, ana, cy));
    expectTaken(await group.entry(pass, ana, "leave"));
    expect(await group.placed(ben)).toEqual({ ok: false, code: "not_found" });
    await eventually(async () => {
      expect((await group.told(ana, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "left" }));
      expect((await group.told(ben, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "ended" }));
      expect((await group.told(cy, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "ended" }));
      expect(await group.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'")).toEqual([]);
    });
  });
});

describe.skipIf(testBuild() === undefined)("a group that is over", () => {
  it("deletes what is sealed or signed at once, keeps telling where people stand, and is wiped after 30 days whoever answered", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.say(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    await ownObject(ben).fails(true);
    expectTaken(await group.entry(pass, ana, "leave"));
    await eventually(async () => expect((await group.told(ana, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "left" })));
    for (const table of ["messages", "keys", "sets", "log", "lacked"]) {
      expect([table, await group.rows(`SELECT count(*) AS left FROM ${table}`)]).toEqual([table, [{ left: 0 }]]);
    }
    expect(await group.rows("SELECT account, what FROM owed")).toEqual([{ account: ben.id, what: "stands" }]);
    later(30 * 86_400_000);
    const { runDurableObjectAlarm } = await import("cloudflare:test");
    await runDurableObjectAlarm(group.stub);
    expect(await group.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'")).toEqual([]);
  });
});

describe.skipIf(testBuild() === undefined)("a join whose own object didn't answer", () => {
  it("lets go at once of the place that own object may have kept", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    const invited = await group.pass(ben);
    await eventually(async () => expect(await group.told(ben, "stands")).toHaveLength(1));
    await ownObject(ben).holds("all", "stands");
    await ownObject(ben).fails(true);
    expectRefused(await group.join(invited, ben), "unavailable");
    await ownObject(ben).fails(false);
    await ownObject(ben).holds("none", "stands");
    expect(await group.rows("SELECT what FROM owed WHERE account = ? AND what = 'stands'", ben.id)).toEqual([{ what: "stands" }]);
  });
});

describe.skipIf(testBuild() === undefined)("where a person stands", () => {
  it("is told again when it changed while the word before was on its way", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    await ownObject(ben).holds("all", "stands");
    expectTaken(await group.invite(pass, ana, ben));
    await eventually(async () => expect(await ownObject(ben).held()).toBe(1));
    expectTaken(await group.entry(await group.pass(ben), ben, "decline"));
    await ownObject(ben).holds("none", "stands");
    await eventually(async () => expect((await group.told(ben, "stands")).map(({ standing }) => standing)).toEqual(["invited", "declined"]));
  });
});

describe.skipIf(testBuild() === undefined)("a removal in a group", () => {
  it("of a message before someone's newest invite isn't theirs to hear of", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    const message = group.message(ana, { to: [ana] });
    expectTaken(await group.send(pass, ana, message));
    const removal = vector(ana.phone, "crypto-objects-talk", "make_removal", {
      chat: group.chat,
      from: ana.account,
      card: { rotations: ana.card.rotations, n: ana.card.n },
      id: message.id,
      at: Date.now() - 200,
      talk: ana.card.talk,
    }).removal as Uint8Array;
    expectTaken(await group.post(pass, "removals", { removal: b64u(removal) }));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.join(await group.pass(ben), ben));
    const page = await group.get(await group.pass(ben), "messages");
    expect([page.body.messages, page.body.now.removals]).toEqual([[], { n: 0 }]);
    expect((await group.get(await group.pass(ben), "removals")).body.removals).toEqual([]);
  });
});

describe.skipIf(testBuild() === undefined)("someone invited again", () => {
  it("is served messages from their newest invite on", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expectTaken(await group.entry(passOf(passes, 1), ben, "leave"));
    group.members = [ana];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    const before = group.newest.seq;
    expectTaken(await group.invite(passOf(passes, 0), ana, ben, { bring: false }));
    // The core takes no `own` entry that carries the account's last card again: a device that joins again signs its `join` under the card the log has,
    // and brings its next one after it.
    const was = ben.twin();
    ben.nextCard();
    const n = group.log.n + 1;
    const join = group.member(was, "join", group.self(was, n));
    const own = group.card(ben, n + 1, entryIdOf(was, join), { cut: { seq: 0, run: zero() } });
    expectTaken(
      await group.put(await group.pass(ben), [
        { entry: join, by: was },
        { entry: own, by: ben, card: ben },
      ]),
    );
    group.members = [ana, ben];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    const page = await group.get(await group.pass(ben), "messages");
    expect(page.body.messages.map((row: { readonly seq: number }) => row.seq)).toEqual([before + 1]);
  });
});
