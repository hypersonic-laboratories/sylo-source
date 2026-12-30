// A person's own object's side of their groups (docs/specs/chats/v1.md, rules 15, 29, 38, 40 to 44, 50, 52 and 53), over a chain, a backend and chats that a test
// sets (./test-own-chats.ts): the group's row and where the person stands, the 50 groups, a group's passes, its bells and alerts, and line notes. The real objects
// together are in ./own-joint.test.ts.
import { CHATS_GROUP_KIND, CHATS_KINDS_QUERY, CHATS_PROOF_HEADER, type ChatPassGiven, MAX_GROUPS } from "@sylo/protocol/chat";
import { describe, expect, it } from "vitest";
import type { PassRefused } from "./own-chats.ts";
import { NOTE_KEPT_MS, OPEN_INVITES, OUT_KEPT_MS, PLACE_MS } from "./own-rules.ts";
import { b64u, random } from "./test-chat.ts";
import { OwnRig } from "./test-own-chats.ts";

const own = (name: string, test: (rig: OwnRig) => Promise<void>): void => it(name, () => OwnRig.run(test));
/** The query of a device that knows groups (rule 53). */
const KINDS = `?${CHATS_KINDS_QUERY}=${CHATS_GROUP_KIND}`;

function given(answer: ChatPassGiven | PassRefused): ChatPassGiven {
  if ("code" in answer) {
    throw new Error(`no pass: ${answer.code}`);
  }
  return answer;
}

/** The person's Sylo moves to their computer, and this object starts again as its relay. */
function movedHome(rig: OwnRig): void {
  rig.head({ home: random(16) });
  rig.restart(true);
}

/** The person is a member of this many groups, each joined now. */
async function memberOf(rig: OwnRig, count: number): Promise<string[]> {
  const chats: string[] = [];
  for (let at = 0; at < count; at += 1) {
    chats.push(await rig.inGroup());
  }
  return chats;
}

/** A device's request to one of the four routes, whose proof passes as the rig says (`proves`). */
function asksFor(rig: OwnRig, method: "GET" | "POST", route: string, body?: unknown): Request {
  const headers = { [CHATS_PROOF_HEADER]: b64u(random(80)), ...(route.startsWith("live") ? { upgrade: "websocket" } : {}) };
  const sent = body === undefined ? {} : { body: JSON.stringify(body) };
  return new Request(`https://edge.example.com/chats/${rig.id}/${route}`, { method, headers, ...sent });
}

describe("a group's ask (rule 15)", () => {
  own("is answered as a direct chat's, and makes no row", async (rig) => {
    const chat = rig.group();
    expect(await rig.own.groupAsks({ chat, account: rig.id, again: false })).toEqual({
      gone: false,
      paused: false,
      head: 3,
      rotations: 0,
      first: rig.self.first,
      tip: rig.self.tip,
    });
    expect([rig.groupRow(chat), rig.own.list(undefined, true)?.chats]).toEqual([undefined, []]);
  });

  own("is `gone` once the backend holds no such account, and a fault for another account or a name that isn't a group's", async (rig) => {
    const chat = rig.group();
    await expect(rig.own.groupAsks({ chat, account: b64u(random(32)), again: false })).rejects.toThrow();
    await expect(rig.own.groupAsks({ chat: `d.${b64u(random(32))}`, account: rig.id, again: false })).rejects.toThrow();
    await expect(rig.own.groupAsks({ chat: "g.AAAAAAAAAAAAAAAAAAAAAB", account: rig.id, again: false })).rejects.toThrow();
    rig.unknown = true;
    expect(await rig.own.groupAsks({ chat, account: rig.id, again: false })).toEqual({ gone: true });
  });
});

describe("where the person stands (rules 29, 40, 43 and 53)", () => {
  own("an invite makes the row, which only a device that knows groups is given, and which is told of the line and the pause at once", async (rig) => {
    const by = b64u(random(32));
    const chat = await rig.inGroup(false, by);
    expect(rig.groupRow(chat)).toEqual({
      chat,
      kind: "group",
      newest: null,
      read: 0,
      unread: 0,
      hidden: false,
      state: "invited",
      by,
      alerts: "all",
      rev: expect.any(Number),
    });
    expect(rig.rows()).toEqual([]);
    expect(rig.chat(chat).heard).toEqual(["line", "pause"]);
    expect(rig.own.due()).toBeUndefined();
  });

  own("goes on to member, and then out, each a change of the row; `by` only while invited", async (rig) => {
    const chat = await rig.inGroup(false);
    const revs = [rig.groupRow(chat)?.rev ?? 0];
    for (const standing of ["member", "left"] as const) {
      await rig.stands(chat, standing);
      expect(rig.groupRow(chat)).toMatchObject({ state: standing });
      expect(rig.groupRow(chat)?.by).toBeUndefined();
      revs.push(rig.groupRow(chat)?.rev ?? 0);
    }
    expect(revs[1]).toBeGreaterThan(revs[0] as number);
    expect(revs[2]).toBeGreaterThan(revs[1] as number);
  });

  for (const out of ["removed", "declined", "ended"] as const) {
    own(`takes ${out} after an invite`, async (rig) => {
      const chat = await rig.inGroup(false);
      await rig.stands(chat, out);
      expect(rig.groupRow(chat)?.state).toBe(out);
    });
  }

  own("takes a word told twice, or late, as nothing: no step back along one invite, and a new invite begins anew", async (rig) => {
    const by = b64u(random(32));
    const chat = rig.group();
    await rig.stands(chat, "invited", { by });
    const invite = rig.inviteOf(chat);
    await rig.stands(chat, "member");
    const rev = rig.groupRow(chat)?.rev;
    await rig.stands(chat, "member");
    await rig.stands(chat, "invited", { by, invite });
    expect(rig.groupRow(chat)).toMatchObject({ state: "member", rev });
    await rig.stands(chat, "left");
    await rig.stands(chat, "member");
    expect(rig.groupRow(chat)?.state).toBe("left");
    await rig.stands(chat, "invited", { by, invite: (invite ?? 0) - 1 });
    expect(rig.groupRow(chat)?.state).toBe("left");
    await rig.stands(chat, "invited", { by });
    expect(rig.groupRow(chat)).toMatchObject({ state: "invited", by });
  });

  own("takes a late `left` of an earlier invite, after a new invite, as nothing", async (rig) => {
    const chat = await rig.inGroup();
    const first = rig.inviteOf(chat);
    const by = b64u(random(32));
    await rig.stands(chat, "invited", { by });
    await rig.stands(chat, "left", { invite: first });
    expect(rig.groupRow(chat)).toMatchObject({ state: "invited", by });
    await rig.stands(chat, "member");
    await rig.stands(chat, "left", { invite: first });
    expect(rig.groupRow(chat)?.state).toBe("member");
  });

  own("takes a late `removed` of an earlier invite, after the person was invited anew and joined, as nothing", async (rig) => {
    const chat = await rig.inGroup();
    const first = rig.inviteOf(chat);
    await rig.stands(chat, "invited");
    await rig.stands(chat, "member");
    await rig.stands(chat, "removed", { invite: first });
    expect(rig.groupRow(chat)?.state).toBe("member");
    const device = rig.device();
    expect(given(await rig.groupPass(device, chat)).chat).toBe(chat);
  });

  own("takes the end of an earlier invite, racing a new one, as nothing, and the end of this one", async (rig) => {
    const chat = await rig.inGroup(false);
    const first = rig.inviteOf(chat);
    await rig.stands(chat, "removed");
    await rig.stands(chat, "invited");
    await rig.stands(chat, "ended", { invite: first });
    expect(rig.groupRow(chat)?.state).toBe("invited");
    await rig.stands(chat, "ended");
    expect(rig.groupRow(chat)?.state).toBe("ended");
  });

  own("orders invites by their log number, not their signers' clocks: a re-invite signed earlier than the invite before is new", async (rig) => {
    const chat = rig.group();
    const [fast, slow] = [b64u(random(32)), b64u(random(32))];
    await rig.stands(chat, "invited", { by: fast, at: rig.now + 240_000 });
    await rig.stands(chat, "declined");
    await rig.stands(chat, "invited", { by: slow, at: rig.now - 180_000 });
    expect(rig.groupRow(chat)).toMatchObject({ state: "invited", by: slow });
    expect(given(await rig.groupPass(rig.device(), chat)).chat).toBe(chat);
  });

  own("takes an invite stored before invites were numbered as invite 0, and refuses one with no inviter or no time", async (rig) => {
    const older = rig.group();
    await rig.own.groupStands({ chat: older, account: rig.id, standing: "invited", by: b64u(random(32)), at: rig.now });
    expect(rig.groupRow(older)?.state).toBe("invited");
    await rig.stands(older, "member");
    expect(rig.groupRow(older)?.state).toBe("member");
    const chat = rig.group();
    const by = b64u(random(32));
    for (const word of [
      { at: rig.now, invite: 3 },
      { by, invite: 3 },
    ]) {
      await expect(rig.own.groupStands({ chat, account: rig.id, standing: "invited", ...word })).rejects.toThrow();
    }
    expect(rig.groupRow(chat)).toBeUndefined();
  });

  own("ends the person's passes in a group they are out of, here too", async (rig) => {
    const device = rig.device();
    const chat = await rig.inGroup();
    given(await rig.groupPass(device, chat));
    await rig.stands(chat, "removed");
    expect(rig.chat(chat).ended).toEqual([device]);
  });

  own("lets the row of a group the person is out of go after `OUT_KEPT_MS`, and never counts it toward the 10000", async (rig) => {
    const first = rig.now;
    const left = await rig.inGroup();
    await rig.stands(left, "left");
    rig.storage.sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
        INSERT INTO own_chats (chat, other, rev, at, line, pause) SELECT 'd.' || i, 'o' || i, i + 10, 0, 9, 9 FROM n`,
    );
    const device = rig.device();
    given(await rig.groupPass(device, rig.group(), true));
    rig.now += 1000;
    const kept = await rig.inGroup();
    expect(await rig.groupPass(device, rig.group(), true)).toEqual({ code: "too_many_chats" });
    await rig.stands(kept, "left");
    rig.now = first + OUT_KEPT_MS;
    await rig.inGroup(false);
    expect([rig.groupRow(left), rig.groupRow(kept)?.state]).toEqual([undefined, "left"]);
  });

  own("keeps `OPEN_INVITES` open invites, and counts the oldest past them as ended", async (rig) => {
    const chats: string[] = [];
    for (let at = 0; at <= OPEN_INVITES; at += 1) {
      rig.now += 1;
      chats.push(await rig.inGroup(false));
    }
    const states = chats.map((chat) => rig.groupRow(chat)?.state);
    expect([states[0], states.slice(1).every((state) => state === "invited")]).toEqual(["ended", true]);
    expect(await rig.groupPass(rig.device(), chats[0] ?? "")).toEqual({ code: "not_found" });
  });

  own("makes no row for a word of a group the person isn't in, and a maker's row at `member` alone", async (rig) => {
    const [left, made] = [rig.group(), rig.group()];
    await rig.stands(left, "removed");
    await rig.stands(left, "ended");
    expect(rig.groupRow(left)).toBeUndefined();
    await rig.stands(made, "member");
    expect(rig.groupRow(made)).toMatchObject({ state: "member" });
    expect(rig.groupRow(made)?.by).toBeUndefined();
  });

  own("answers the same, and makes the row the same, for an invite from someone the person blocked (rule 51)", async (rig) => {
    const blocked = b64u(random(32));
    rig.self.blocks.push(blocked);
    rig.own.changed({ list: "blocked", op: "add", account: blocked, forget: false });
    const chat = await rig.inGroup(false, blocked);
    expect(rig.groupRow(chat)).toMatchObject({ state: "invited", by: blocked, hidden: false });
  });

  own("brings back the row of a group left long ago with a new invite, though it would go now", async (rig) => {
    const chat = await rig.inGroup();
    await rig.stands(chat, "left");
    const rev = rig.groupRow(chat)?.rev as number;
    rig.now += OUT_KEPT_MS + 1;
    await rig.stands(chat, "invited");
    expect(rig.groupRow(chat)).toMatchObject({ state: "invited" });
    expect(rig.groupRow(chat)?.rev).toBeGreaterThan(rev);
  });

  own("gives no `rev` twice, when the row with the highest goes", async (rig) => {
    await rig.inGroup();
    const left = await rig.inGroup();
    await rig.stands(left, "left");
    const rev = rig.groupRow(left)?.rev as number;
    rig.now += OUT_KEPT_MS;
    const next = await rig.inGroup(false);
    expect(rig.groupRow(left)).toBeUndefined();
    expect(rig.groupRow(next)?.rev).toBeGreaterThan(rev);
  });

  own("ends no open invite whose join holds a place, and takes a word of the group's own over an end set here", async (rig) => {
    const chats: string[] = [];
    for (let at = 0; at < OPEN_INVITES; at += 1) {
      rig.now += 1;
      chats.push(await rig.inGroup(false));
    }
    const [placed, spare] = [chats[0] ?? "", chats[1] ?? ""];
    expect(await rig.joins(placed)).toEqual({ ok: true });
    const device = rig.device();
    given(await rig.groupPass(device, spare));
    rig.now += 1;
    await rig.inGroup(false);
    expect([rig.groupRow(placed)?.state, rig.groupRow(spare)?.state]).toEqual(["invited", "ended"]);
    expect(rig.chat(spare).ended).toEqual([device]);
    await rig.stands(spare, "invited", { invite: rig.inviteOf(spare) });
    expect(rig.groupRow(spare)?.state).toBe("ended");
    await rig.stands(spare, "member");
    expect(rig.groupRow(spare)?.state).toBe("member");
  });

  own("ends first the open invites from someone the person blocked, then the oldest of whoever invited them most", async (rig) => {
    const [many, blocked] = [b64u(random(32)), b64u(random(32))];
    rig.self.blocks.push(blocked);
    rig.own.changed({ list: "blocked", op: "add", account: blocked, forget: false });
    const invite = async (by = b64u(random(32))): Promise<string> => {
      rig.now += 1;
      const chat = rig.group();
      await rig.stands(chat, "invited", { by });
      return chat;
    };
    const oldest = await invite();
    const theirs: string[] = [];
    for (let at = 0; at < 50; at += 1) {
      theirs.push(await invite(many));
    }
    for (let at = 0; at < 48; at += 1) {
      await invite();
    }
    const fromBlocked = await invite(blocked);
    await invite();
    expect(rig.groupRow(fromBlocked)?.state).toBe("ended");
    await invite();
    expect([rig.groupRow(theirs[0] ?? "")?.state, rig.groupRow(theirs[1] ?? "")?.state, rig.groupRow(oldest)?.state]).toEqual(["ended", "invited", "invited"]);
  });

  own("fails, to be told again, while the object holds no chain to answer by", async (rig) => {
    const chat = rig.group();
    rig.chain = undefined;
    await expect(rig.stands(chat, "invited")).rejects.toThrow();
  });
});

describe("the 50 groups (rules 42 and 52)", () => {
  own("count the groups the person is a member of, not open invites: a join past them is `too_many_groups`", async (rig) => {
    await memberOf(rig, MAX_GROUPS - 1);
    const [one, two] = [await rig.inGroup(false), await rig.inGroup(false)];
    expect(await rig.joins(one)).toEqual({ ok: true });
    expect(await rig.joins(two)).toEqual({ ok: false, code: "too_many_groups" });
    // Asked again for its place, the same join is let through again.
    expect(await rig.joins(one)).toEqual({ ok: true });
    await rig.stands(one, "member");
    expect(await rig.joins(two)).toEqual({ ok: false, code: "too_many_groups" });
    expect(await rig.joins(one)).toEqual({ ok: true });
  });

  own("let a place go with any other word, or by itself once `PLACE_MS` passed with no `member`", async (rig) => {
    await memberOf(rig, MAX_GROUPS - 1);
    const [one, two] = [await rig.inGroup(false), await rig.inGroup(false)];
    expect(await rig.joins(one)).toEqual({ ok: true });
    await rig.stands(one, "invited", { invite: rig.inviteOf(one) });
    expect(await rig.joins(two)).toEqual({ ok: true });
    rig.now += PLACE_MS - 1;
    expect(await rig.joins(one)).toEqual({ ok: false, code: "too_many_groups" });
    rig.now += 1;
    expect(await rig.joins(one)).toEqual({ ok: true });
  });

  own("count a group that was left no more", async (rig) => {
    const chats = await memberOf(rig, MAX_GROUPS);
    const next = await rig.inGroup(false);
    expect(await rig.joins(next)).toEqual({ ok: false, code: "too_many_groups" });
    await rig.stands(chats[0] ?? "", "left");
    expect(await rig.joins(next)).toEqual({ ok: true });
  });

  own("count a `make` pass's place, kept as long as the pass and `PLACE_MS` after, and refuse a make past them", async (rig) => {
    const device = rig.device();
    await memberOf(rig, MAX_GROUPS - 1);
    const made = rig.group();
    given(await rig.groupPass(device, made, true));
    const invited = await rig.inGroup(false);
    expect(await rig.joins(invited)).toEqual({ ok: false, code: "too_many_groups" });
    expect(await rig.groupPass(device, rig.group(), true)).toEqual({ code: "too_many_groups" });
    // The make is asked for again: its place stands.
    given(await rig.groupPass(device, made, true));
    rig.passesEnd();
    expect(await rig.joins(invited)).toEqual({ ok: false, code: "too_many_groups" });
    rig.now += PLACE_MS;
    expect(await rig.joins(invited)).toEqual({ ok: true });
    // A make whose place went first is a member's row all the same: `member` never refuses, and 50 is a soft bound under words that come late.
    await rig.stands(made, "member");
    await rig.stands(invited, "member");
    expect([rig.groupRow(made)?.state, rig.groupRow(invited)?.state]).toEqual(["member", "member"]);
  });

  own("keep a make's place as the maker's row once its first entries are stored", async (rig) => {
    const device = rig.device();
    await memberOf(rig, MAX_GROUPS - 1);
    const made = rig.group();
    given(await rig.groupPass(device, made, true));
    await rig.stands(made, "member");
    rig.passesEnd();
    expect(await rig.joins(await rig.inGroup(false))).toEqual({ ok: false, code: "too_many_groups" });
    expect(rig.groupRow(made)?.state).toBe("member");
  });

  own("let a make's place go when the chat's object took no pass", async (rig) => {
    const device = rig.device();
    await memberOf(rig, MAX_GROUPS - 1);
    const made = rig.group();
    rig.chat(made).answer = { ok: false, code: "not_found" };
    expect(await rig.groupPass(device, made, true)).toEqual({ code: "not_found" });
    expect(await rig.joins(await rig.inGroup(false))).toEqual({ ok: true });
  });
});

describe("a group's pass (rules 6, 7 and 38)", () => {
  own("is given for a group the person is invited to or a member of, named by the group and not another person", async (rig) => {
    const device = rig.device();
    for (const join of [false, true]) {
      const chat = await rig.inGroup(join);
      const pass = given(await rig.groupPass(device, chat));
      expect([pass.chat, pass.can]).toEqual([chat, "send"]);
      const [placed] = rig.chat(chat).passes;
      expect(placed).toMatchObject({ account: rig.id, chat, device, kind: "send", until: pass.until });
      expect(placed?.other).toBeUndefined();
      expect(placed?.make).toBeUndefined();
    }
  });

  own("is `not_found` for a group not in the list, or one the person left, was taken out of or declined", async (rig) => {
    const device = rig.device();
    expect(await rig.groupPass(device, rig.group())).toEqual({ code: "not_found" });
    for (const out of ["left", "removed", "declined", "ended"] as const) {
      const chat = await rig.inGroup(out !== "declined" && out !== "ended");
      await rig.stands(chat, out);
      expect(await rig.groupPass(device, chat)).toEqual({ code: "not_found" });
      expect(await rig.groupPass(device, chat, true)).toEqual({ code: "not_found" });
    }
  });

  own("says `make` for a name the list hasn't got, and only then", async (rig) => {
    const device = rig.device();
    const chat = rig.group();
    given(await rig.groupPass(device, chat, true));
    expect(rig.chat(chat).passes.at(-1)).toMatchObject({ chat, make: true, kind: "send" });
    expect(rig.groupRow(chat)).toBeUndefined();
    await rig.stands(chat, "member");
    given(await rig.groupPass(device, chat, true));
    expect(rig.chat(chat).passes.at(-1)?.make).toBeUndefined();
  });

  own("asks no contact, and reads for someone restricted; such a person makes nothing", async (rig) => {
    const device = rig.device();
    const chat = await rig.inGroup();
    rig.self.restricted = true;
    rig.now += 600_001;
    expect(given(await rig.groupPass(device, chat)).can).toBe("read");
    expect(await rig.groupPass(device, rig.group(), true)).toEqual({ code: "no_contact" });
  });

  own("sends and makes for someone whose Sylo is at home, from its relay (from 1.6)", async (rig) => {
    const device = rig.device();
    const chat = await rig.inGroup();
    rig.head({ home: random(16) });
    rig.restart(true);
    rig.now += 600_001;
    expect(given(await rig.groupPass(device, chat)).can).toBe("send");
    const made = rig.group();
    expect(given(await rig.groupPass(device, made, true)).can).toBe("send");
    expect(rig.chat(made).passes.at(-1)).toMatchObject({ make: true, kind: "send" });
  });

  own("is `invalid_request` for a name that isn't a group's, and `unavailable` while the backend never answered", async (rig) => {
    const device = rig.device();
    expect(await rig.groupPass(device, `d.${b64u(random(32))}`)).toEqual({ code: "invalid_request" });
    expect(await rig.groupPass(device, "g.short")).toEqual({ code: "invalid_request" });
    rig.selfFails = true;
    expect(await rig.groupPass(device, await rig.inGroup())).toEqual({ code: "unavailable" });
    expect(await rig.groupPass(device, rig.group(), true)).toEqual({ code: "unavailable" });
  });

  own("ends a sending pass when the person may send no more, as a direct chat's, and none when their Sylo moves home", async (rig) => {
    const device = rig.device();
    const chat = await rig.inGroup();
    given(await rig.groupPass(device, chat));
    rig.head({ home: random(16) });
    await rig.settled();
    expect(rig.chat(chat).ended).toEqual([]);
    rig.self.restricted = true;
    rig.now += 11_000;
    await rig.own.groupAsks({ chat, account: rig.id, again: true });
    await rig.settled();
    expect(rig.chat(chat).ended).toEqual([device]);
  });
});

describe("a group's bells and alerts (rules 31, 32 and 50)", () => {
  own("count what came before the first bell since joining as read, and each message after the read mark as unread", async (rig) => {
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 40);
    expect(rig.groupRow(chat)).toMatchObject({ newest: { seq: 40, mine: false }, read: 39, unread: 1 });
    await rig.ringsIn(chat, 43);
    expect(rig.groupRow(chat)).toMatchObject({ read: 39, unread: 4 });
    await rig.own.set({ chat, read: 42, count: 0 });
    expect(rig.groupRow(chat)).toMatchObject({ read: 42, unread: 1 });
    expect(rig.alerts.length).toBe(2);
  });

  own("move the read mark up to the person's own message", async (rig) => {
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 5);
    await rig.own.chatSent({ chat, account: rig.id, seq: 8, at: rig.now });
    expect(rig.groupRow(chat)).toMatchObject({ newest: { seq: 8, mine: true }, read: 8, unread: 0 });
    await rig.ringsIn(chat, 10);
    expect(rig.groupRow(chat)).toMatchObject({ read: 8, unread: 2 });
    // One the person wrote before a later bell came still moves the mark.
    await rig.own.chatSent({ chat, account: rig.id, seq: 9, at: rig.now });
    expect(rig.groupRow(chat)).toMatchObject({ newest: { seq: 10, mine: false }, read: 9, unread: 1 });
  });

  own("count from the next bell again for someone who joined anew", async (rig) => {
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 5);
    await rig.stands(chat, "left");
    await rig.stands(chat, "invited", { by: b64u(random(32)), at: rig.now + 1 });
    await rig.stands(chat, "member");
    await rig.ringsIn(chat, 90);
    expect(rig.groupRow(chat)).toMatchObject({ read: 89, unread: 1 });
  });

  for (const [where, relay] of [
    ["", false],
    [", in a relay of a Sylo on the person's computer too (from 1.6)", true],
  ] as const) {
    own(`follow the person's own setting: all, mentions or off${where}`, async (rig) => {
      if (relay) {
        movedHome(rig);
      }
      const chat = await rig.inGroup();
      await rig.ringsIn(chat, 1);
      expect((await rig.own.set({ chat, alerts: "mentions" })) as object).toMatchObject({ alerts: "mentions" });
      await rig.ringsIn(chat, 2);
      await rig.ringsIn(chat, 3, { mentioned: true });
      await rig.own.set({ chat, alerts: "off" });
      await rig.ringsIn(chat, 4, { mentioned: true });
      expect(rig.alerts.length).toBe(2);
      expect(rig.groupRow(chat)?.unread).toBe(4);
    });

    own(`come 120 times in an hour for one sender${where}`, async (rig) => {
      if (relay) {
        movedHome(rig);
      }
      const chat = await rig.inGroup();
      const sender = b64u(random(32));
      for (let seq = 1; seq <= 122; seq += 1) {
        await rig.ringsIn(chat, seq, { sender });
        rig.now += 1000;
      }
      expect(rig.alerts.length).toBe(120);
      await rig.ringsIn(chat, 123);
      expect(rig.alerts.length).toBe(121);
    });
  }

  own("ask the backend once more before they decide, when its last answer is more than 600000 ms old: a block it took counts", async (rig) => {
    const blocked = b64u(random(32));
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 1, { sender: blocked });
    rig.self.blocks.push(blocked);
    rig.now += 600_001;
    await rig.ringsIn(chat, 2, { sender: blocked });
    expect(rig.alerts.length).toBe(1);
    await rig.ringsIn(chat, 3);
    expect(rig.alerts.length).toBe(2);
  });

  own("ask the backend nothing for a bell that can never ring: alerts off, mentions with none, or a hidden group, however old its answer", async (rig) => {
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 1);
    expect(rig.alerts.length).toBe(1);
    await rig.own.set({ chat, alerts: "off" });
    rig.now += 600_001;
    const asks = rig.asks.length;
    await rig.ringsIn(chat, 2, { mentioned: true });
    await rig.own.set({ chat, alerts: "mentions" });
    await rig.ringsIn(chat, 3);
    await rig.own.set({ chat, alerts: "all" });
    await rig.own.set({ chat, hidden: true });
    await rig.ringsIn(chat, 4);
    expect([rig.asks.length - asks, rig.alerts.length]).toEqual([0, 1]);
  });

  own("ask none for a sender the person blocked, a group they hid or aren't a member of any more, or one open on a device", async (rig) => {
    const blocked = b64u(random(32));
    rig.self.blocks.push(blocked);
    rig.own.changed({ list: "blocked", op: "add", account: blocked, forget: false });
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 1, { sender: blocked });
    await rig.ringsIn(chat, 2, { open: true });
    await rig.own.set({ chat, hidden: true });
    await rig.ringsIn(chat, 3);
    await rig.own.set({ chat, hidden: false });
    await rig.stands(chat, "left");
    await rig.ringsIn(chat, 4);
    expect([rig.alerts.length, rig.groupRow(chat)?.newest?.seq]).toEqual([0, 3]);
  });

  own("ask none in a relay either, for a sender the person blocked, a group they hid, or one open on a device (from 1.6)", async (rig) => {
    movedHome(rig);
    const blocked = b64u(random(32));
    rig.self.blocks.push(blocked);
    rig.own.changed({ list: "blocked", op: "add", account: blocked, forget: false });
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 1);
    expect(rig.alerts.length).toBe(1);
    await rig.ringsIn(chat, 2, { sender: blocked });
    await rig.ringsIn(chat, 3, { open: true });
    await rig.own.set({ chat, hidden: true });
    await rig.ringsIn(chat, 4);
    expect([rig.alerts.length, rig.groupRow(chat)?.newest?.seq]).toEqual([1, 4]);
  });

  own("bring back a lost row as a member's: a bell rings for a member alone", async (rig) => {
    const chat = rig.group();
    await rig.ringsIn(chat, 7);
    expect(rig.groupRow(chat)).toMatchObject({ state: "member", read: 6, unread: 1 });
    expect(rig.alerts.length).toBe(1);
  });

  own("change no standing: a late bell leaves a row invited anew as it is, and so does one ahead of the word of a join", async (rig) => {
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 3);
    await rig.stands(chat, "removed");
    await rig.stands(chat, "invited", { by: b64u(random(32)), at: rig.now + 1 });
    const before = rig.groupRow(chat);
    await rig.ringsIn(chat, 9);
    expect(rig.groupRow(chat)).toEqual(before);
    expect(before).toMatchObject({ state: "invited", newest: { seq: 3 } });
    await rig.stands(chat, "member");
    await rig.ringsIn(chat, 12);
    expect(rig.groupRow(chat)).toMatchObject({ state: "member", read: 11, unread: 1 });
    expect(rig.alerts.length).toBe(2);
  });

  own("take a bell told again, and refuse one from the person themselves", async (rig) => {
    const chat = await rig.inGroup();
    await rig.ringsIn(chat, 3);
    await rig.ringsIn(chat, 3);
    expect(rig.alerts.length).toBe(1);
    await expect(rig.ringsIn(chat, 4, { sender: rig.id })).rejects.toThrow();
  });
});

describe("a line note (rule 44)", () => {
  own("is the account's own statements after the one asked from, read as its own record, page after page", async (rig) => {
    rig.line = [random(40), random(40), random(40), random(40), random(40), random(40)];
    const chat = await rig.inGroup();
    const said = await rig.own.groupNote({ chat, account: rig.id, after: { n: 1, id: random(32) } });
    expect(said).toEqual({ statements: rig.line.slice(2) });
    expect(rig.lineAsks).toEqual([2, 4]);
  });

  own(
    "is read once for the groups that ask after the same statement, again after `NOTE_KEPT_MS` or a lock-out, and never for a group the person is out of",
    async (rig) => {
      rig.line = [random(40), random(40), random(40)];
      const [one, two, left] = [await rig.inGroup(), await rig.inGroup(), await rig.inGroup()];
      await rig.stands(left, "left");
      const after = { n: 1, id: random(32) };
      const notes = await Promise.all([one, two].map((chat) => rig.own.groupNote({ chat, account: rig.id, after })));
      expect(notes).toEqual([{ statements: rig.line.slice(2) }, { statements: rig.line.slice(2) }]);
      expect(rig.lineAsks).toEqual([2]);
      expect(await rig.own.groupNote({ chat: left, account: rig.id, after })).toEqual({ none: true });
      rig.now += NOTE_KEPT_MS;
      await rig.own.groupNote({ chat: one, account: rig.id, after });
      rig.head({ rotations: 1 });
      await rig.own.groupNote({ chat: one, account: rig.id, after });
      expect(rig.lineAsks).toEqual([2, 2, 2]);
    },
  );

  own("is `none` when nothing follows, the account has no line or the backend holds none, and a fault the backend's fault", async (rig) => {
    const chat = await rig.inGroup();
    const note = () => {
      rig.now += NOTE_KEPT_MS;
      return rig.own.groupNote({ chat, account: rig.id, after: { n: 0, id: random(32) } });
    };
    expect(await note()).toEqual({ none: true });
    rig.line = [];
    expect(await note()).toEqual({ none: true });
    rig.line = 404;
    expect(await note()).toEqual({ none: true });
    rig.line = 503;
    await expect(note()).rejects.toThrow();
    await expect(rig.own.groupNote({ chat, account: b64u(random(32)), after: { n: 0, id: random(32) } })).rejects.toThrow();
  });
});

describe("what a group is told (rules 15 and 26)", () => {
  own("a lock-out reaches every group the person is in, and none they are out of", async (rig) => {
    const [member, invited, left] = [await rig.inGroup(), await rig.inGroup(false), await rig.inGroup()];
    await rig.stands(left, "left");
    for (const chat of [member, invited, left]) {
      rig.chat(chat).heard.length = 0;
    }
    rig.head({ rotations: 1 });
    await rig.settled();
    expect([rig.chat(member).heard, rig.chat(invited).heard].map((heard) => heard.filter((what) => what === "line"))).toEqual([
      ["line", "line"],
      ["line", "line"],
    ]);
    expect(rig.chat(left).heard).toEqual([]);
  });

  own("a group that holds nothing of the account is told no more", async (rig) => {
    const chat = rig.group();
    rig.chat(chat).answer = { ok: false, code: "not_found" };
    await rig.stands(chat, "member");
    expect(rig.chat(chat).heard).toEqual(["line", "pause"]);
    expect(rig.own.due()).toBeUndefined();
  });

  own("a deletion reaches every group the person is in, and none they are out of", async (rig) => {
    const [member, left] = [await rig.inGroup(), await rig.inGroup()];
    await rig.stands(left, "removed");
    await rig.own.goodbye();
    expect([rig.chat(member).gone, rig.chat(left).gone]).toEqual([1, 0]);
  });
});

describe("the routes, for a device that knows groups (rule 53)", () => {
  own("give the groups' rows only with `kinds=group`, on the list and its socket", async (rig) => {
    rig.proves = rig.device();
    const [direct, chat] = [await rig.chatted(), await rig.inGroup()];
    const list = async (query: string) => (await (await rig.own.fetch(asksFor(rig, "GET", `list${query}`))).json()) as { chats: { chat: string }[] };
    expect((await list("")).chats.map((row) => row.chat)).toEqual([direct.chat]);
    expect((await list(KINDS)).chats.map((row) => row.chat).sort()).toEqual([direct.chat, chat].sort());
    expect((await rig.own.fetch(asksFor(rig, "GET", `list?${CHATS_KINDS_QUERY}=direct`))).status).toBe(400);
    expect((await rig.own.fetch(asksFor(rig, "GET", `list${KINDS}&${CHATS_KINDS_QUERY}=${CHATS_GROUP_KIND}`))).status).toBe(400);
    const sockets = [await rig.own.fetch(asksFor(rig, "GET", "live")), await rig.own.fetch(asksFor(rig, "GET", `live${KINDS}`))];
    expect(sockets.map(({ status }) => status)).toEqual([101, 101]);
    // (a device has one socket: the second closed the first, so another device opens the older build's)
    const older = rig.device();
    rig.proves = older;
    const old = await rig.own.fetch(asksFor(rig, "GET", "live"));
    const frames = (response: Response): string[] => {
      const seen: string[] = [];
      response.webSocket?.accept();
      response.webSocket?.addEventListener("message", ({ data }) => seen.push(String(data)));
      return seen;
    };
    const [heardOld, heardNew] = [frames(old), frames(sockets[1] as Response)];
    await rig.ringsIn(chat, 2);
    await rig.rings(direct, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(heardOld.map((frame) => JSON.parse(frame).chat)).toEqual([direct.chat]);
    expect(heardNew.map((frame) => JSON.parse(frame).chat)).toEqual([chat, direct.chat]);
    expect((await rig.own.fetch(asksFor(rig, "GET", `live?${CHATS_KINDS_QUERY}=other`))).status).toBe(400);
  });

  own("give a group's pass for `chat` and `make`, and set its alerts, never a direct chat's mute", async (rig) => {
    rig.proves = rig.device();
    const chat = rig.group();
    const pass = await rig.own.fetch(asksFor(rig, "POST", "pass", { chat, make: true }));
    expect([pass.status, ((await pass.json()) as { chat: string }).chat]).toEqual([200, chat]);
    await rig.stands(chat, "member");
    const set = await rig.own.fetch(asksFor(rig, "POST", "set", { chat, alerts: "off" }));
    expect([set.status, await set.json()]).toEqual([200, { row: expect.objectContaining({ chat, kind: "group", alerts: "off" }) }]);
    for (const body of [
      { chat, muted: true },
      { chat, make: false },
      { chat, with: b64u(random(32)) },
      { chat: `d.${b64u(random(32))}`, alerts: "off" },
    ]) {
      const route = "make" in body || "with" in body ? "pass" : "set";
      expect((await rig.own.fetch(asksFor(rig, "POST", route, body))).status).toBe(400);
    }
    expect(await (await rig.own.fetch(asksFor(rig, "POST", "pass", { chat: rig.group() }))).json()).toEqual({ error: "not_found" });
  });
});

describe("what is kept", () => {
  own("adds the groups' tables beside a list made before groups were", async (rig) => {
    await rig.chatted();
    rig.storage.sql.exec("DROP TABLE own_groups; DROP TABLE own_group_places; DROP TABLE own_chat_revs");
    rig.restart();
    const chat = await rig.inGroup();
    expect(rig.groupRow(chat)?.state).toBe("member");
  });

  own("adds the columns and the table added since beside a list of groups made before them", async (rig) => {
    const before = await rig.inGroup();
    rig.storage.sql.exec("ALTER TABLE own_groups DROP COLUMN invite_n; ALTER TABLE own_groups DROP COLUMN ended_here; DROP TABLE own_chat_revs");
    rig.restart();
    expect(rig.groupRow(before)?.state).toBe("member");
    await rig.stands(before, "left");
    const chat = await rig.inGroup();
    expect([rig.groupRow(before)?.state, rig.groupRow(chat)?.state]).toEqual(["left", "member"]);
    rig.now += OUT_KEPT_MS;
    await rig.inGroup(false);
    expect(rig.groupRow(before)).toBeUndefined();
  });
});
