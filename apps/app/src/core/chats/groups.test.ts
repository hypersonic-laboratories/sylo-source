// The person's groups on a phone (./groups.ts), against an honest object: a group made with its invites, an invite shown before joining exactly as rule 41
// says, and hidden from someone who blocked its admin or doesn't have them as a contact; and joining from the list.
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import type { GroupHead } from "./group-kept.ts";
import type { GroupCore } from "./group-log.ts";
import { alertMembers, type PhoneGroups } from "./groups.ts";
import { GroupServer, groupsOf, Person } from "./test-group.ts";

const b64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

describe.skipIf(noPhoneCore)("the person's groups", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const started: PhoneGroups[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const groups of started.splice(0)) {
      groups.stop();
    }
    vi.useRealTimers();
  });
  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 60; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  /** Ana's group, made from her list with Ben and Cy invited; Ben and Cy are her contacts, and Cy is Ben's. */
  const made = async () => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const server = new GroupServer(core);
    const anas = groupsOf(core, server, ana, [ben, cy]);
    started.push(anas.groups);
    const chat = anas.groups.make("Book club", "Ana", [b64(ben.account), b64(cy.account)]);
    await pass(2000);
    return { ana, ben, cy, server, anas, chat };
  };
  const listOf = async (server: GroupServer, person: Person, contacts: readonly Person[], blocked?: ReadonlySet<string>) => {
    const theirs = groupsOf(core, server, person, contacts, blocked);
    started.push(theirs.groups);
    theirs.groups.start();
    await pass(2000);
    return theirs;
  };

  test("are made with their invites, and an invite shows its name, who invited, the person's contacts in it and how many others", async () => {
    const { ana, ben, cy, server, chat } = await made();
    expect(chat).toBe(server.chat);
    // the make is the first request under its pass, before anything is read
    expect(server.asked.slice(0, 2)).toEqual(["POST pass", "POST log"]);
    expect(server.group?.invited).toHaveLength(2);
    const bens = await listOf(server, ben, [ana, cy]);
    expect(bens.groups.view.invites).toEqual([{ chat, name: "Book club", by: b64(ana.account), contacts: [], others: 0, at: expect.any(Number) }]);
    expect(bens.groups.view.groups).toEqual([]);
  });

  test("an invite is checked once and let go of, and checked again only when its row changes", async () => {
    const { ana, ben, server } = await made();
    const bens = await listOf(server, ben, [ana]);
    expect(bens.groups.view.invites).toHaveLength(1);
    expect(bens.groups.held).toBe(0);
    const reads = server.asked.filter((each) => each === "GET log").length;
    bens.groups.start();
    await pass(2000);
    expect(server.asked.filter((each) => each === "GET log").length).toBe(reads);
    expect(bens.groups.view.invites).toHaveLength(1);
  });

  test("before the account is deleted, a group where the person is the only admin is handed on (rule 47)", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Ben");
    await pass(3000);
    const handed = anas.groups.handOn();
    await pass(5000);
    expect(await handed).toEqual({ unreached: [] });
    expect(server.group?.members.every((each) => each.admin)).toBe(true);
    // with another admin there is nothing to hand on, and nothing is signed
    const entries = server.log?.n;
    const again = anas.groups.handOn();
    await pass(5000);
    expect(await again).toEqual({ unreached: [] });
    expect(server.log?.n).toBe(entries);
  });

  test("a group that can't be reached is named, and the deletion may go on", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Ben");
    await pass(3000);
    server.failed.push(...Array.from({ length: 200 }, () => "POST log"));
    const handed = anas.groups.handOn();
    await pass(40_000);
    expect(await handed).toEqual({ unreached: [chat] });
  });

  test("an invite shown is hidden once the person blocks its admin, with no restart", async () => {
    const { ana, ben, server } = await made();
    const blocked = new Set<string>();
    const bens = await listOf(server, ben, [ana], blocked);
    expect(bens.groups.view.invites).toHaveLength(1);
    blocked.add(b64(ana.account));
    await bens.groups.refreshPeople();
    await pass(2000);
    expect(bens.groups.view.invites).toEqual([]);
  });

  test("an invite isn't shown from an admin the person blocked, or who isn't their contact", async () => {
    const { ana, ben, cy, server } = await made();
    const blocked = await listOf(server, ben, [ana], new Set([b64(ana.account)]));
    expect(blocked.groups.view.invites).toEqual([]);
    const stranger = await listOf(server, cy, []);
    expect(stranger.groups.view.invites).toEqual([]);
  });

  test("an invite shown is joined from the list, and the group is the person's", async () => {
    const { ana, ben, server, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    expect(bens.groups.join(chat as string, "Ben")).toBe(true);
    await pass(3000);
    expect(server.group?.members.map((each) => b64(each.account))).toContain(b64(ben.account));
    // someone who wasn't shown the invite can't join it
    expect(bens.groups.join("g.AAAAAAAAAAAAAAAAAAAAAA", "Ben")).toBe(false);
  });
  test("an invite is answered once: joined, it shows no more, and neither a second join nor a not-now is taken", async () => {
    const { ana, ben, server, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    server.failed.push(...Array.from({ length: 5 }, () => "POST log"));
    expect(bens.groups.join(chat as string, "Ben")).toBe(true);
    expect(bens.groups.view.invites).toEqual([]);
    expect(bens.groups.join(chat as string, "Ben")).toBe(false);
    expect(bens.groups.decline(chat as string)).toBe(false);
    // while the join is on its way the group is on the list, joining
    expect(bens.groups.view.groups).toEqual([expect.objectContaining({ chat, state: "invited", joining: true, name: "Book club" })]);
  });

  test("a join refused for good shows the invite again, and a new join is taken with the old refusal let go", async () => {
    const { ana, ben, server, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    server.refusing.set("POST log", { error: "bad_entry", more: { detail: "not_allowed" }, times: 1 });
    expect(bens.groups.join(chat as string, "Ben")).toBe(true);
    await pass(3000);
    const group = bens.groups.open(chat as string);
    expect(group?.view.steps).toEqual([expect.objectContaining({ kind: "join", failed: expect.any(String) })]);
    expect(bens.groups.view.invites.map((each) => each.chat)).toEqual([chat]);
    expect(bens.groups.join(chat as string, "Ben")).toBe(true);
    expect(group?.view.steps.filter((step) => step.failed !== undefined)).toEqual([]);
    await pass(3000);
    group?.close();
    expect(server.group?.members.map((each) => b64(each.account))).toContain(b64(ben.account));
  });

  test("hands on within 30 s however many groups it can't reach, and names them", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Ben");
    await pass(3000);
    server.failed.push(...Array.from({ length: 400 }, () => "POST log"));
    let said: { readonly unreached: readonly string[] } | undefined;
    void anas.groups.handOn().then((outcome) => {
      said = outcome;
    });
    await pass(30_500);
    expect(said).toEqual({ unreached: [chat] });
  });

  test("a group's row has its newest message and who is in it, by what this phone holds, with no group open", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Benji");
    await pass(3000);
    const group = anas.groups.open(chat as string);
    group?.send("See you at 7");
    await pass(3000);
    group?.close();
    // the list's rows are read as it starts
    anas.groups.start();
    await pass(2000);
    const row = anas.groups.view.groups.find((each) => each.chat === chat);
    expect(row?.last).toEqual({ as: "words", from: b64(ana.account), mine: true, words: "See you at 7" });
    expect(row?.people?.map((each) => [each.account === b64(ana.account), each.mine])).toEqual([
      [true, true],
      [false, false],
    ]);
  });
  // rule 54: the desktop app's window reads a group for an alert with no socket, so the group's object counts it open on no device and the phone still rings
  test("a group's messages after the read mark are read for an alert with no socket, with whom they mention, and a screen opens its socket", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Benji");
    await pass(3000);
    const group = anas.groups.open(chat as string);
    group?.send("Who has the book?");
    group?.send("Ben, can you bring it?", [b64(ben.account)]);
    await pass(3000);
    group?.close();
    // Ben's desktop, which never had the group open: the sockets it opens are kept by where, the list's (`/chats/…`) or the group's (`/chat/…`)
    const opened: string[] = [];
    const open = server.open;
    const counted = (ask: Parameters<typeof open>[0]) => {
      opened.push(new URL(ask.url).pathname);
      return open(ask);
    };
    Object.defineProperty(server, "open", { value: counted });
    const groupSockets = () => opened.filter((path) => path.startsWith("/chat/")).length;
    const window = await listOf(server, ben, [ana]);
    const stop = window.groups.listen();
    await pass(2000);
    expect(opened.filter((path) => path.startsWith("/chats/")).length).toBeGreaterThan(0);
    const peeked = await Promise.all([window.groups.peek(chat as string), pass(3000)]).then(([lines]) => lines);
    expect(peeked?.map(({ from, words, mentioned, blocked }) => [from === b64(ana.account), words, mentioned, blocked])).toEqual([
      [true, "Ben, can you bring it?", true, false],
      [true, "Who has the book?", false, false],
    ]);
    expect(groupSockets()).toBe(0);
    expect(window.groups.held).toBe(0);
    // a screen on it opens its socket, as for any group on the screen
    const shown = window.groups.open(chat as string);
    await pass(1000);
    expect(groupSockets()).toBeGreaterThan(0);
    shown?.close();
    stop();
    expect(await window.groups.peek("g.nothing")).toBeUndefined();
  });

  test("what the alert keys take of a group: its name, its members with the keys the log gave and their own names, and the person's setting (rule 388)", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Benji");
    await pass(3000);
    const group = anas.groups.open(chat as string);
    group?.send("See you at 7");
    await pass(3000);
    group?.close();
    anas.groups.start();
    await pass(2000);
    const [candidate] = anas.groups.alertCandidates();
    expect(candidate).toMatchObject({ chat, state: "member", name: "Book club", alerts: "all", hidden: false });
    const members = candidate?.members ?? [];
    // Ana herself by her account alone; Ben with the identity and card the log has of him, and the name he gave himself
    expect(members.find((each) => b64(each.account) === b64(ana.account))).toEqual({ account: ana.account });
    const benMember = members.find((each) => b64(each.account) === b64(ben.account));
    expect(benMember).toMatchObject({ account: ben.account, known: { identity: ben.identity, rotations: ben.card.rotations, n: ben.card.n } });
    // on Ben's phone, which opened the set that carries it: Ana with the name she gave herself
    bens.groups.open(chat as string)?.close();
    await pass(3000);
    const anaOnBens = bens.groups.alertCandidates()[0]?.members.find((each) => b64(each.account) === b64(ana.account));
    expect(anaOnBens).toEqual({ account: ana.account, known: { identity: ana.identity, rotations: ana.card.rotations, n: ana.card.n }, name: "Ana" });
    // a change of the setting moves the marks the keeper listens by, and the time of a message doesn't
    const before = anas.groups.alertMarks();
    await anas.groups.setAlerts(chat as string, "off");
    await pass();
    const offMarks = anas.groups.alertMarks();
    expect(offMarks).not.toBe(before);
    // a rename and a member's new own name move them too, from the open group's head as it is kept, with the store not read again
    const again = anas.groups.open(chat as string);
    let told = 0;
    const stop = anas.groups.subscribe(() => {
      told += 1;
    });
    again?.rename("Climbing");
    await pass(3000);
    const renamed = anas.groups.alertMarks();
    expect(renamed).not.toBe(offMarks);
    expect(anas.groups.alertCandidates()[0]?.name).toBe("Climbing");
    again?.setOwnName("Annie");
    await pass(3000);
    expect(anas.groups.alertMarks()).not.toBe(renamed);
    expect(told).toBeGreaterThan(0);
    stop();
    again?.close();
  });
});

describe("a group's members as the alert keys take them (rule 388)", () => {
  const filled = (byte: number, length = 32): Uint8Array => new Uint8Array(length).fill(byte);
  const [me, sam] = [filled(1), filled(2)];
  /** The core's reads, standing in: a card says its number, a line statement its number, lock-outs, identity and id, by their first byte. */
  const said = new Map<number, { readonly object: Record<string, unknown>; readonly id: Uint8Array }>();
  const core = {
    decodeObject: (_type: string, bytes: Uint8Array) => {
      const read = said.get(bytes[0] ?? 0);
      return read === undefined ? { ok: false, code: "malformed" } : { ok: true, ...read };
    },
  } as unknown as Pick<GroupCore, "decodeObject">;
  const ids = (...each: number[]): Uint8Array => new Uint8Array(each.flatMap((one) => [...filled(one)]));
  /** Sam's log: one line whose statements 0 and 1 have the ids 10 and 11, his card at statement 1, and `last` his statement read as `statement`. */
  const head = (statement: { readonly rotations: number; readonly n: number; readonly id: number }, lineIds = ids(10, 11), names = [{ n: 7 }]): GroupHead => {
    said.set(50, { object: { rotations: 0, n: 1 }, id: filled(0) });
    said.set(60, { object: { rotations: statement.rotations, n: statement.n, identity: filled(99) }, id: filled(statement.id) });
    const card = { card: filled(50, 4), step: "own", cut: { seq: 0, run: filled(0) }, statement: { n: 1, id: filled(11) } };
    const log = {
      chat: "g.x",
      n: 9,
      id: filled(0),
      accounts: [{ account: sam, last: filled(60, 4), lines: [{ ids: lineIds, held: 1, cards: [card] }] }],
      group: {
        maker: me,
        members: [
          { account: me, name: { n: 3 } },
          { account: sam, name: { n: 7 } },
        ],
        invited: [],
        named: { n: 2, hash: filled(0) },
      },
    };
    return { log, names: names.map(({ n }) => ({ account: sam, name: "Sam", salt: filled(0, 16), n })) } as unknown as GroupHead;
  };
  const samOf = (given: GroupHead) => alertMembers(core, given, me).find((each) => each.account === sam);

  it("gives a member the identity of their newest statement on the line their card is on, and the name of their newest name entry", () => {
    expect(samOf(head({ rotations: 0, n: 1, id: 11 }))).toEqual({ account: sam, known: { identity: filled(99), rotations: 0, n: 1 }, name: "Sam" });
    // the person themselves comes by their account alone
    expect(alertMembers(core, head({ rotations: 0, n: 1, id: 11 }), me)[0]).toEqual({ account: me });
  });

  it("gives no keys past a lock-out whose card hasn't come, nor for a statement of another line, and no name of an older entry", () => {
    expect(samOf(head({ rotations: 1, n: 1, id: 11 }))?.known).toBeUndefined();
    expect(samOf(head({ rotations: 0, n: 1, id: 12 }))?.known).toBeUndefined();
    expect(samOf(head({ rotations: 0, n: 2, id: 12 }))?.known).toBeUndefined();
    expect(samOf(head({ rotations: 0, n: 1, id: 11 }, ids(10, 11), [{ n: 5 }]))?.name).toBeUndefined();
  });
});
