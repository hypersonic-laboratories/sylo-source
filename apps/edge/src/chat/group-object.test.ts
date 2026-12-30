// A group's object in workerd, asked as devices ask it, through the Worker's route, with passes a stand-in for each person's own object placed (docs/specs/chats/
// v1.md, rules 38 to 53): making a group, passes for members and invited accounts, invites, joins and their own objects, leaving and taking out, key sets, the
// bounds of member entries, line notes, the two marks, alerts and mentions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testBuild } from "../test-peers.ts";
import { DAY_MEMBER_ENTRIES, ENTRY_CLOCK_MS, INVITE_MS, NOTE_WAIT_MS } from "./group-rules.ts";
import { atNoon, b64u, ChatPerson, eventually, expectRefused, expectTaken, later, random, zero } from "./test-chat.ts";
import { entryIdOf, GroupChat, type GroupPass } from "./test-group.ts";

beforeEach(atNoon);
afterEach(() => {
  vi.useRealTimers();
});

const tables = (group: GroupChat) => group.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'");

/** The group's object runs its alarm now, as it would at the time it set. */
async function runAlarm(group: GroupChat): Promise<void> {
  const { runDurableObjectAlarm } = await import("cloudflare:test");
  await runDurableObjectAlarm(group.stub);
}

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

describe.skipIf(testBuild() === undefined)("making a group", () => {
  it("takes one first pass for a name with no log, and its first request makes the group with its maker's card, `make` and epoch 1", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expect(await group.placed(ana)).toEqual({ ok: false, code: "not_found" });
    expect(await tables(group)).toEqual([]);
    const pass = await group.pass(ana, { make: true });
    expect(await group.placed(ben, true)).toEqual({ ok: false, code: "not_found" });
    expectTaken(await group.begin(pass, ana));
    expect(group.log.n).toBe(2);
    const log = await group.get(pass, "log");
    expect([log.status, log.body.entries.length, log.body.newest.n]).toEqual([200, 2, 2]);
    const keys = await group.get(pass, "keys");
    expect(keys.body.sets.map((set: { readonly epoch: number }) => set.epoch)).toEqual([1]);
    await eventually(async () => expect(await group.told(ana, "stands")).toEqual([expect.objectContaining({ standing: "member" })]));
  });

  it("keeps nothing when the first request under its one pass doesn't make the group, or the pass ends with none", async () => {
    const group = await GroupChat.make(1);
    const ana = person(group, 0);
    const pass = await group.pass(ana, { make: true });
    expectRefused(await group.get(pass, "messages"), "not_found");
    expect(await tables(group)).toEqual([]);
    await group.pass(ana, { make: true });
    later(700_000);
    await runAlarm(group);
    expect(await tables(group)).toEqual([]);
  });

  it("refuses a make whose time is off by more than rule 39's clock, with the object's time, and takes the same again signed by it", async () => {
    const group = await GroupChat.make(1);
    const ana = person(group, 0);
    const pass = await group.pass(ana, { make: true });
    const refused = await group.begin(pass, ana, { at: Date.now() - ENTRY_CLOCK_MS - 5000 });
    expectRefused(refused, "bad_entry", { detail: "wrong_time", at: expect.any(Number) });
    expectTaken(await group.begin(pass, ana, { at: refused.body.at }));
  });
});

describe.skipIf(testBuild() === undefined)("passes in a group", () => {
  it("are for members and invited accounts alone, and an invited account's reads the log and puts its own entries", async () => {
    const group = await GroupChat.make(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expect(await group.placed(ben)).toEqual({ ok: false, code: "not_found" });
    expectTaken(await group.invite(pass, ana, ben));
    await eventually(async () => expect(await group.told(ben, "stands")).toEqual([expect.objectContaining({ standing: "invited", by: ana.id })]));
    const invited = await group.pass(ben);
    expect((await group.get(invited, "log")).status).toBe(200);
    for (const path of ["messages", "keys", "removals", "notes"]) {
      expectRefused(await group.get(invited, path), "not_member");
    }
    expectRefused(await group.send(invited, ben, group.message(ben)), "not_member");
    expectRefused(await group.post(invited, "unopened", { epoch: 1 }), "not_member");
    expect(await group.placed(cy)).toEqual({ ok: false, code: "not_found" });
  });

  it("is invited still after its account joined: it asks for a new pass", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    const invited = await group.pass(ben);
    expectTaken(await group.join(invited, ben));
    expectRefused(await group.get(invited, "messages"), "not_member");
    const member = await group.pass(ben);
    expect((await group.get(member, "messages")).status).toBe(200);
  });
});

describe.skipIf(testBuild() === undefined)("joining", () => {
  it("asks the joiner's own object first, which refuses past 50 groups", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    const invited = await group.pass(ben);
    await group.joins(ben, false);
    expectRefused(await group.join(invited, ben), "too_many_groups");
    expect(await group.told(ben, "joins")).toHaveLength(1);
    await group.joins(ben, true);
    expectTaken(await group.join(invited, ben));
    await eventually(async () => expect((await group.told(ben, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "member" })));
  });

  it("needs a sending pass, and makes a key set due that takes the new member in", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.say(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectRefused(await group.join(await group.pass(ben, { kind: "read" }), ben), "read_only");
    expectTaken(await group.join(await group.pass(ben), ben));
    expectRefused(await group.say(pass, ana), "old_set");
    // A set that leaves the new member out names the wrong people.
    expectRefused(await group.say(pass, ana, { renew: true, set: { to: [ana] } }), "bad_set", { detail: "wrong_members" });
    expectTaken(await group.say(pass, ana, { renew: true }));
  });

  it("lets the set that takes the new member in hand them the epochs from their invite on, and none before", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    // The invite made a set due that isn't sealed to the one invited.
    expectTaken(await group.say(pass, ana, { renew: true }));
    const since = group.epoch;
    expectTaken(await group.join(await group.pass(ben), ben));
    const early = { renew: true, set: { missed: [{ account: ben.account, epoch: 1 }] } };
    expectRefused(await group.say(pass, ana, early), "bad_set", { detail: "wrong_members" });
    expectTaken(await group.say(pass, ana, { renew: true, set: { missed: [{ account: ben.account, epoch: since }] } }));
  });

  it("serves the new member no message from before their invite", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, cy] = [person(group, 0), await ChatPerson.make()];
    await group.says(cy);
    const ana0 = passOf(passes, 0);
    expectTaken(await group.say(ana0, ana, { renew: true }));
    expectTaken(await group.say(ana0, ana));
    const before = group.newest.seq;
    // `cy` isn't one of the group's people the helper made: invite them by hand.
    (group.people as ChatPerson[]).push(cy);
    expectTaken(await group.invite(ana0, ana, cy));
    expectTaken(await group.join(await group.pass(cy), cy));
    expectTaken(await group.say(ana0, ana, { renew: true }));
    const page = await group.get(await group.pass(cy), "messages");
    expect(page.body.messages.map((row: { readonly seq: number }) => row.seq)).toEqual([before + 1]);
  });
});

describe.skipIf(testBuild() === undefined)("member entries", () => {
  it("refuse an invite under an epoch that isn't the newest set's, and one by someone who isn't an admin", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), await ChatPerson.make()];
    await group.says(cy);
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expectRefused(await group.invite(passOf(passes, 0), ana, cy, { epoch: group.epoch - 1 }), "bad_entry", { detail: "old_set" });
    expectRefused(await group.invite(passOf(passes, 1), ben, cy), "bad_entry", { detail: "not_allowed" });
  });

  it("are signed by the pass's own account alone, and bound to 50 a UTC day for each signer", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectRefused(await group.entry(passOf(passes, 0), ben, "leave"), "bad_entry", { detail: "wrong_account" });
    await group.rows("UPDATE people SET entry_day = ?, day_entries = ? WHERE account = ?", Math.floor(Date.now() / 86_400_000), DAY_MEMBER_ENTRIES, ana.id);
    expectRefused(await group.entry(passOf(passes, 0), ana, "name", { epoch: group.epoch, ...group.self(ana, group.log.n + 1) }), "day_full");
    later(86_400_000);
    expectTaken(await group.entry(await group.pass(ana), ana, "name", { epoch: group.epoch, ...group.self(ana, group.log.n + 1) }));
  });

  it("come in rule 39's bodies alone: a rename brings its set, a name none", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const ana = person(group, 0);
    const pass = passOf(passes, 0);
    expectRefused(await group.entry(pass, ana, "rename", { named: random(32) }), "invalid_request");
    const name = group.member(ana, "name", { epoch: group.epoch, ...group.self(ana, group.log.n + 1) });
    expectRefused(await group.putLog(pass, [name], group.set(ana).set), "invalid_request");
    const rename = group.member(ana, "rename", { named: random(32) });
    const set = group.set(ana, { log: { n: group.log.n + 1, id: entryIdOf(ana, rename) } });
    expectTaken(await group.put(pass, [{ entry: rename, by: ana }], set));
  });
});

describe.skipIf(testBuild() === undefined)("what a pass puts in a group", () => {
  it("is card entries, `leave` and `decline` alone for a reading pass", async () => {
    const { group } = await GroupChat.joined(2);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), await ChatPerson.make()];
    await group.says(cy);
    const reading = await group.pass(ana, { kind: "read" });
    expectRefused(await group.invite(reading, ana, cy), "read_only");
    expectRefused(await group.entry(reading, ana, "name", { epoch: group.epoch, ...group.self(ana, group.log.n + 1) }), "read_only");
    expectTaken(await group.entry(await group.pass(ben, { kind: "read" }), ben, "leave"));
  });

  it("is a `decline` of an invited account's own, which ends its passes and tells its own object", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    const invited = await group.pass(ben, { kind: "read" });
    expectRefused(await group.entry(invited, ben, "leave"), "not_member");
    expectTaken(await group.entry(invited, ben, "decline"));
    expectRefused(await group.get(invited, "log"), "no_pass");
    await eventually(async () => expect((await group.told(ben, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "declined" })));
  });

  it("asks the invited person's own object about the card the admin brings, and refuses one on another line than it vouches for", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    const truly = ben.said;
    ben.startOver();
    await group.says(ben, truly);
    expectRefused(await group.invite(pass, ana, ben), "bad_entry", { detail: "wrong_line" });
    expect((await group.told(ben, "asked")).map(({ again }) => again)).toEqual([true]);
  });

  it("is a group's body under its own limit, unless it holds a run of `more`", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const entries = Array.from({ length: 40 }, () => b64u(random(8192)));
    expectRefused(await group.post(passOf(passes, 0), "log", { entries }), "too_large");
  });
});

describe.skipIf(testBuild() === undefined)("leaving and taking out", () => {
  it("lets the last admin name the next with `admin` then `leave`, in one body", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    const admin = group.member(ana, "admin", { of: ben.account });
    const leave = group.member(ana, "leave", { n: group.log.n + 2, prev: entryIdOf(ana, admin) });
    expectTaken(
      await group.put(passOf(passes, 0), [
        { entry: admin, by: ana },
        { entry: leave, by: ana },
      ]),
    );
    group.members = [ben, cy];
    expectTaken(await group.say(passOf(passes, 1), ben, { renew: true }));
    const dan = await ChatPerson.make();
    await group.says(dan);
    expectTaken(await group.invite(passOf(passes, 1), ben, dan));
  });

  it("ends the person's passes at once, tells their own object, and makes a set due without them", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expectTaken(await group.entry(passOf(passes, 1), ben, "leave"));
    group.members = [ana, cy];
    expectRefused(await group.get(passOf(passes, 1), "messages"), "no_pass");
    expect(await group.placed(ben)).toEqual({ ok: false, code: "not_found" });
    await eventually(async () => expect((await group.told(ben, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "left" })));
    expectRefused(await group.say(passOf(passes, 2), cy), "old_set");
    expectRefused(await group.say(passOf(passes, 2), cy, { renew: true, set: { to: [ana, ben, cy] } }), "bad_set", { detail: "wrong_members" });
    expectTaken(await group.say(passOf(passes, 2), cy, { renew: true }));
  });

  it("tells each word with the log number of the person's newest invite, and drops a bell still owed to one who is no member any more", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    await eventually(async () => expect(await group.told(ben, "rang")).toHaveLength(1));
    // The next bell waits its 5 seconds (rule 31).
    expectTaken(await group.say(passOf(passes, 0), ana));
    expect(await group.rows("SELECT account FROM bells WHERE account = ?", ben.id)).toHaveLength(1);
    const invited = (await group.told(ben, "stands")).find(({ standing }) => standing === "invited");
    expectTaken(await group.entry(passOf(passes, 1), ben, "leave"));
    expect(await group.rows("SELECT account FROM bells WHERE account = ?", ben.id)).toEqual([]);
    expect(await group.rows("SELECT what FROM owed WHERE account = ? AND what = 'ring'", ben.id)).toEqual([]);
    await eventually(async () =>
      expect((await group.told(ben, "stands")).at(-1)).toEqual({ what: "stands", chat: group.chat, standing: "left", invite: invited?.invite }),
    );
    expect(invited).toMatchObject({ invite: expect.any(Number), at: expect.any(Number), by: ana.id });
    // The maker was never invited: their words carry no invite.
    expect((await group.told(ana, "stands")).at(-1)).toEqual({ what: "stands", chat: group.chat, standing: "member" });
  });

  it("adds the invite's number beside a group made before it, and tells an invite stored before it with none", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, cy, dan] = [person(group, 0), await ChatPerson.make(), await ChatPerson.make()];
    await group.says(cy);
    await group.says(dan);
    const pass = passOf(passes, 0);
    expectTaken(await group.invite(pass, ana, cy));
    // The group as #6474 made it, its invite stored then, and its object started again.
    const { abortAllDurableObjects } = await import("cloudflare:test");
    await group.rows("ALTER TABLE people DROP COLUMN invite_n");
    await abortAllDurableObjects();
    expectTaken(await group.invite(pass, ana, dan));
    await eventually(async () => expect((await group.told(dan, "stands")).at(-1)).toMatchObject({ standing: "invited", invite: expect.any(Number) }));
    expectTaken(await group.entry(pass, ana, "remove", { of: cy.account }));
    await eventually(async () => expect((await group.told(cy, "stands")).at(-1)).toEqual({ what: "stands", chat: group.chat, standing: "removed" }));
  });

  it("takes a remove of a member only with its set, and of an invited account alone", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), await ChatPerson.make()];
    await group.says(cy);
    const pass = passOf(passes, 0);
    expectRefused(await group.entry(pass, ana, "remove", { of: ben.account }), "invalid_request");
    const remove = group.member(ana, "remove", { of: ben.account });
    const set = group.set(ana, { to: [ana], log: { n: group.log.n + 1, id: entryIdOf(ana, remove) } });
    expectTaken(await group.put(pass, [{ entry: remove, by: ana }], set));
    group.members = [ana];
    expectRefused(await group.get(passOf(passes, 1), "log"), "no_pass");
    expectTaken(await group.invite(pass, ana, cy));
    expectTaken(await group.entry(pass, ana, "remove", { of: cy.account }));
    expect(await group.placed(cy)).toEqual({ ok: false, code: "not_found" });
  });

  it("wipes the group once no member is left who isn't gone", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectTaken(await group.entry(passOf(passes, 1), ben, "leave"));
    expect(await group.api.tellGone({ account: ana.id })).toEqual({ ok: true });
    expect(await tables(group)).toEqual([]);
  });
});

describe.skipIf(testBuild() === undefined)("an invite", () => {
  it("ends after 30 days: its person's own object is told, and gets no pass", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    later(INVITE_MS + 1000);
    expect(await group.placed(ben)).toEqual({ ok: false, code: "not_found" });
    await group.pass(ana);
    await runAlarm(group);
    await eventually(async () => expect((await group.told(ben, "stands")).at(-1)).toEqual(expect.objectContaining({ standing: "ended" })));
  });
});

describe.skipIf(testBuild() === undefined)("the two marks", () => {
  it("closed stops messages and member entries but leaving, and reading goes on", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), await ChatPerson.make()];
    await group.says(cy);
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expect(await group.api.closeGroup()).toEqual({ ok: true });
    expect(await group.api.closeGroup()).toEqual({ ok: true });
    expectRefused(await group.say(passOf(passes, 0), ana), "closed");
    expectRefused(await group.invite(passOf(passes, 0), ana, cy), "closed");
    expect((await group.get(passOf(passes, 1), "messages")).status).toBe(200);
    expectTaken(await group.entry(passOf(passes, 1), ben, "leave"));
    expect((await group.get(passOf(passes, 0), "messages")).body.now.closed).toBe(true);
  });

  it("gone refuses nobody else, shows its epoch, and makes a set due that leaves the person out", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expect(await group.api.tellGone({ account: ben.id })).toEqual({ ok: true });
    const page = await group.get(passOf(passes, 0), "messages");
    expect(page.body.now.marks).toEqual([{ account: ben.id, epoch: group.epoch }]);
    expectRefused(await group.say(passOf(passes, 0), ana), "old_set");
    expectRefused(await group.say(passOf(passes, 0), ana, { renew: true }), "bad_set", { detail: "wrong_members" });
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, cy] } }));
  });
});

describe.skipIf(testBuild() === undefined)("a lock-out in a group", () => {
  it("makes the others wait at most 60000 ms for a line note, and `no_note` ends the wait at once", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    await group.notes(ben, { fails: true });
    await ben.lockOut();
    await group.says(ben);
    expect(await group.api.tellLine({ account: ben.id, rotations: ben.rotations })).toEqual({ ok: true });
    const waiting = await group.say(passOf(passes, 0), ana);
    expectRefused(waiting, "waiting");
    expect(Number(waiting.headers.get("retry-after"))).toBeLessThanOrEqual(NOTE_WAIT_MS / 1000);
    later(NOTE_WAIT_MS + 1000);
    expectTaken(await group.say(passOf(passes, 0), ana));
  });

  it("keeps a line note that goes on from the log to the statement told, serves it to members, and makes a set due that leaves the person out on it", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    const carried = ben.line.length;
    await ben.lockOut();
    await group.notes(ben, { statements: ben.line.slice(carried).map(({ bytes }) => bytes) });
    await group.says(ben);
    const { gone: _gone, paused: _paused, head: _head, ...line } = ben.said;
    expect(await group.api.tellLine({ account: ben.id, ...line })).toEqual({ ok: true });
    await eventually(async () => expect((await group.get(passOf(passes, 0), "notes")).body.notes).toHaveLength(1));
    const note = (await group.get(passOf(passes, 0), "notes")).body.notes[0];
    expect(note.account).toBe(ben.id);
    expectRefused(await group.say(passOf(passes, 0), ana), "old_set");
    const last = ben.line.at(-1);
    if (last === undefined) {
      throw new Error("no statement");
    }
    const out = [{ account: ben.account, n: last.n, id: last.id }];
    expectRefused(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, cy], out: [{ ...out[0], id: random(32) } as never] } }), "bad_set", {
      detail: "wrong_members",
    });
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, set: { to: [ana, cy], out } }));
  });
});

describe.skipIf(testBuild() === undefined)("a member's pause, set before 1.6 (rules 17 and 44)", () => {
  it("refuses their own sends alone, and has the group ask their own object again, once in 60000 ms, until a lift is taken", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    await group.says(ana, { ...ana.said, paused: true, head: 9 });
    await group.api.tellPaused({ account: ana.id, paused: true, head: 9 });
    const asks = async () => (await group.told(ana, "asked")).length;
    const before = await asks();
    expectTaken(await group.say(passOf(passes, 1), ben, { renew: true }));
    expectRefused(await group.say(passOf(passes, 0), ana), "paused");
    await eventually(async () => expect(await asks()).toBe(before + 1));
    later(30_000);
    expectRefused(await group.say(passOf(passes, 0), ana), "paused");
    // Of 1.6 now: its lift has a lower number, which is taken since the group asked for it so.
    await group.says(ana, { ...ana.said, paused: false, head: 2 });
    later(30_000);
    expectRefused(await group.say(passOf(passes, 0), ana), "paused");
    await eventually(async () => expect(await group.rows("SELECT paused, head FROM members WHERE account = ?", ana.id)).toEqual([{ paused: 0, head: 9 }]));
    expectTaken(await group.say(passOf(passes, 0), ana));
    expect(await asks()).toBe(before + 2);
  });
});

describe.skipIf(testBuild() === undefined)("a member who waits for their note", () => {
  it("signs no member entry but `leave`", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    await group.notes(ben, { fails: true });
    expect(await group.api.tellLine({ account: ben.id, rotations: ben.rotations + 1 })).toEqual({ ok: true });
    expectRefused(await group.entry(passOf(passes, 1), ben, "name", { epoch: group.epoch, ...group.self(ben, group.log.n + 1) }), "bad_entry", {
      detail: "card_void",
    });
    expectTaken(await group.entry(passOf(passes, 1), ben, "leave"));
  });
});

describe.skipIf(testBuild() === undefined)("key sets and alerts", () => {
  it("count a set that didn't open only from someone it was sealed to", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    expectTaken(await group.say(pass, ana, { renew: true }));
    expectTaken(await group.join(await group.pass(ben), ben));
    expect((await group.post(await group.pass(ben), "unopened", { epoch: group.epoch, set: true })).status).toBe(200);
    expect(await group.rows("SELECT unopened FROM keys WHERE epoch = ?", group.epoch)).toEqual([{ unopened: 0 }]);
  });

  it("take a set that didn't open once, never from its maker, and make the next one due", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const ana = person(group, 0);
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expect((await group.post(passOf(passes, 0), "unopened", { epoch: group.epoch, set: true })).status).toBe(200);
    expectTaken(await group.say(passOf(passes, 0), ana));
    expect((await group.post(passOf(passes, 1), "unopened", { epoch: group.epoch, set: true })).status).toBe(200);
    expectRefused(await group.say(passOf(passes, 0), ana), "old_set");
  });

  it("ring each member but the sender with their own alert, and tell who was mentioned", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben, cy] = [person(group, 0), person(group, 1), person(group, 2)];
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true, mentions: [cy] }));
    await eventually(async () => {
      const [benRang, cyRang] = [await group.told(ben, "rang"), await group.told(cy, "rang")];
      expect(benRang.at(-1)).toEqual(expect.objectContaining({ mentioned: false, alert: expect.any(Uint8Array) }));
      expect(cyRang.at(-1)).toEqual(expect.objectContaining({ mentioned: true }));
      expect(benRang.at(-1)?.alert?.length).toBe(2304);
    });
    expect(await group.told(ana, "rang")).toEqual([]);
  });

  it("refuse mentions of someone who isn't a member, and an alert without a part for each of the set's people", async () => {
    const { group, passes } = await GroupChat.joined(3);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const stranger = await ChatPerson.make();
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    expectRefused(await group.send(passOf(passes, 0), ana, group.message(ana, { mentions: [stranger] })), "invalid_request");
    expectRefused(await group.send(passOf(passes, 0), ana, group.message(ana, { to: [ana, ben] })), "invalid_request");
  });

  it("take an epoch said lacking once, from the invite on, and make the next set due", async () => {
    const { group, passes } = await GroupChat.joined(2);
    const ana = person(group, 0);
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
    const lacked = group.epoch;
    expect((await group.post(passOf(passes, 1), "unopened", { epoch: lacked })).status).toBe(200);
    expectRefused(await group.post(passOf(passes, 1), "unopened", { epoch: lacked }), "not_due");
    expectRefused(await group.post(passOf(passes, 1), "unopened", { epoch: 1 }), "not_due");
    expectRefused(await group.say(passOf(passes, 0), ana), "old_set");
    expectTaken(await group.say(passOf(passes, 0), ana, { renew: true }));
  });

  it("show an invited account's socket the log alone", async () => {
    const group = await GroupChat.make(2);
    const [ana, ben] = [person(group, 0), person(group, 1)];
    const pass = await group.pass(ana, { make: true });
    expectTaken(await group.begin(pass, ana));
    expectTaken(await group.say(pass, ana));
    expectTaken(await group.invite(pass, ana, ben));
    const live = await group.live(await group.pass(ben));
    expect(live.frames[0]).toEqual(expect.objectContaining({ type: "now", newest: { seq: 0, run: b64u(zero()) }, epoch: 0 }));
    expectTaken(await group.say(pass, ana, { renew: true }));
    expectTaken(await group.entry(pass, ana, "name", { epoch: group.epoch, ...group.self(ana, group.log.n + 1) }));
    await eventually(() => expect(live.frames.map(({ type }) => type)).toContain("entries"));
    expect(live.frames.map(({ type }) => type)).not.toContain("message");
    expect(live.frames.map(({ type }) => type)).not.toContain("set");
  });
});
