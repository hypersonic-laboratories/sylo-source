// What the run with five people found (tools/dev-qa/groups-run.ts), each against an object that checks a body's form and cuts as the edge does
// (./test-group.ts): a make before the account's own line was read, a join after a not-now, an invite once the group has a message, an invite that goes stale,
// a set somebody lacked an epoch of, a new member who writes at once, a card after a lock-out, and an invite again after leaving.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import type { PhoneGroups } from "./groups.ts";
import { GroupPhone, GroupServer, groupsOf, Person } from "./test-group.ts";

describe.skipIf(noPhoneCore)("what the run with five people found", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const phones: GroupPhone[] = [];
  const lists: PhoneGroups[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const phone of phones.splice(0)) {
      phone.group.close();
    }
    for (const list of lists.splice(0)) {
      list.stop();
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
  const phoneOf = (server: GroupServer, person: Person, contacts: readonly Person[] = []): GroupPhone => {
    const phone = new GroupPhone(core, server, person, contacts);
    phones.push(phone);
    return phone;
  };
  const wordsOn = (phone: GroupPhone): readonly string[] =>
    phone.group.view.lines.map((line) => (line.shown.as === "words" ? line.shown.words : `(${line.shown.as})`));
  /** Ana's group, with Ben and Cy her contacts; Ben and Cy aren't each other's. */
  const made = async () => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben, cy]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    return { ana, ben, cy, server, phone };
  };
  /** `person`, invited, opens the group and joins it. */
  const joins = async (server: GroupServer, person: Person, contacts: readonly Person[], me: string): Promise<GroupPhone> => {
    const phone = phoneOf(server, person, contacts);
    phone.group.start();
    await pass();
    phone.group.act({ kind: "join", me });
    await pass(1000);
    return phone;
  };

  test("a make goes with the account's own line, read first where this run of the app hasn't read it", async () => {
    const ana = new Person(core, "Ana");
    const server = new GroupServer(core);
    const phone = new GroupPhone(core, server, ana, [], undefined, { lineRead: false });
    phones.push(phone);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass(1000);
    expect(phone.group.view).toMatchObject({ stand: "member", steps: [] });
    expect(server.log?.n).toBe(2);
    expect(phone.ownLineReads).toBeGreaterThan(0);
  });

  test("a join after a not-now goes with the person's own card entry in place of the one the first invite brought (rules 39 and 42)", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "decline" });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    phone.group.act({ kind: "invite", account: ben.account });
    await pass(1000);
    bens.group.run();
    await pass(1000);
    expect(bens.group.view.stand).toBe("invited");
    bens.group.act({ kind: "join", me: "Benji" });
    await pass(1000);
    expect(bens.group.view.steps).toEqual([]);
    expect(server.group?.members).toHaveLength(2);
  });

  test("an invite after the first message brings the card cut at the newest message, and is signed again after a behind", async () => {
    const { ben, cy, server, phone } = await made();
    phone.group.send("First words");
    await pass(1000);
    phone.group.act({ kind: "invite", account: ben.account });
    await pass(1000);
    expect(phone.group.view.steps).toEqual([]);
    expect(server.group?.invited).toHaveLength(1);
    // another message comes in that this phone hasn't read when it signs: the object answers behind, and the invite goes with the newer cut
    server.refusing.set("POST log", { error: "behind", times: 1 });
    phone.group.act({ kind: "invite", account: cy.account });
    await pass(2000);
    expect(phone.group.view.steps).toEqual([]);
    expect(server.group?.invited).toHaveLength(2);
  });

  test("a set a lack was said of counts as due only while it is the newest set (rule 45), as the object counts it", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = await joins(server, ben, [ana], "Benji");
    phone.group.send("One");
    await pass(1000);
    // somebody said the newest set didn't open for them, and a newer set came since
    server.unopenedSets.add(server.sets.at(-1)?.epoch ?? 0);
    bens.nextCard();
    bens.group.act({ kind: "card" });
    await pass(1000);
    phone.group.send("Two");
    await pass(1000);
    const epochs = server.sets.length;
    phone.group.run();
    await pass(1000);
    server.strictDue = true;
    phone.group.send("Three");
    await pass(5000);
    expect(phone.group.view.waiting).toEqual([]);
    expect(server.sets).toHaveLength(epochs);
    expect(server.asked.filter((each) => each === "POST messages").length).toBeLessThan(8);
  });

  test("a member who isn't the new member's contact takes the set they make right after joining, and reads them", async () => {
    const { ana, ben, cy, server, phone } = await made();
    // Cy's line has gone on past its first statement, as every phone's does once it made its keys: Ben, who isn't Cy's contact, bears out its first id alone
    cy.restate();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = await joins(server, ben, [ana], "Benji");
    phone.group.send("Hi Ben");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    phone.group.act({ kind: "invite", account: cy.account });
    await pass(1000);
    const cys = await joins(server, cy, [ana], "Cy");
    // Cy writes at once: the set Cy's message brings takes Cy in
    cys.group.send("Hello, I'm new");
    await pass(1000);
    bens.group.run();
    phone.group.run();
    await pass(2000);
    expect(bens.group.view.stand).toBe("member");
    expect(bens.group.head.broken).not.toBe(true);
    expect(wordsOn(bens)).toEqual(["Hi Ben", "Hello, I'm new"]);
    expect(wordsOn(phone)).toEqual(["Hi Ben", "Hello, I'm new"]);
  });

  test("after a lock-out the person's new card goes in once, before their next message, which goes under it (rules 18 and 44)", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = await joins(server, ben, [ana], "Benji");
    phone.group.send("Before");
    await pass(1000);
    bens.group.send("Mine before");
    await pass(1000);
    phone.group.run();
    await pass(1000);
    ben.lockOut();
    bens.nextCardAfterLockOut();
    // nothing walks the list here after the new card came: the message itself puts the card in first
    bens.group.send("Mine after");
    await pass(3000);
    const puts = server.asked.filter((each) => each === "POST log").length;
    await pass(10_000);
    expect(bens.group.view.waiting).toEqual([]);
    expect(server.rows.at(-1)?.card).toEqual({ rotations: 1, n: 1 });
    expect(server.asked.filter((each) => each === "POST log").length).toBe(puts);
  });

  test("someone taken back after a lock-out who writes first reads what came while they were out (rules 44 and 45)", async () => {
    const { ana, ben, server, phone } = await made();
    server.live = true;
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = await joins(server, ben, [ana], "Benji");
    phone.group.send("Before");
    await pass(1000);
    const carried = ben.line.length;
    ben.lockOut();
    // Ben's own object told the chat, and its line note is in: Ana's next message leaves Ben out (rule 44)
    server.notes = [{ account: encodeBase64url(ben.account), statements: ben.line.slice(carried).map(({ bytes }) => encodeBase64url(bytes)) }];
    server.tell({ type: "note", account: encodeBase64url(ben.account) });
    await pass(1000);
    phone.group.send("While you were out");
    await pass(1000);
    const out = server.sets.at(-1)?.epoch;
    bens.group.run();
    await pass(1000);
    // out, Ben's phone says no epoch lacking: no set could hand it to Ben, and the object takes no such word
    expect(server.unopened).toEqual([]);
    expect(server.asked.filter((each) => each === "POST unopened")).toEqual([]);
    // Ben's new card, then Ben writes first: Ben's own set takes Ben back with nothing missed, as Ben holds no secret of the epoch Ben was out of
    bens.nextCardAfterLockOut();
    bens.group.send("I'm back");
    await pass(3000);
    expect(server.unopened).toEqual([{ account: encodeBase64url(ben.account), epoch: out }]);
    // the word makes the next set due once more: Ana, who holds that epoch, hands it on with her next message
    phone.group.run();
    await pass(1000);
    phone.group.send("Welcome back");
    await pass(1000);
    bens.group.run();
    await pass(3000);
    expect(wordsOn(bens)).toEqual(["Before", "While you were out", "I'm back", "Welcome back"]);
  });

  test("a word answered not_due, as when the object holds a set that left the person out which their phone hasn't read, is said again once, after a newer set", async () => {
    const { ana, ben, server, phone } = await made();
    server.live = true;
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    // a message after the invite: its set isn't sealed to Ben, who isn't a member yet (rule 45)
    phone.group.send("Hello");
    await pass(1000);
    const lacking = server.sets.at(-1)?.epoch;
    // Ben comes to lack that epoch; the object answers Ben's word not_due once, as it does while its newest set leaves Ben out, a set Ben's phone hasn't read
    // (nor the one that took Ben back after it)
    server.refusing.set("POST unopened", { error: "not_due", times: 1 });
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Benji" });
    await pass(1000);
    const name = phone.group.head.name as NonNullable<GroupPhone["group"]["head"]["name"]>;
    /** A set of Ana's for Ana and Ben, as another device of hers that holds no earlier secret makes it: it hands Ben nothing. */
    const setOfAnas = async (): Promise<void> => {
      const forced = await phone.talk.group.makeGroupKeySet({
        ...{ newest: ana.card.bytes, chat: server.chat, epoch: (server.sets.at(-1)?.epoch ?? 0) + 1, others: [ben.card.bytes] },
        ...{ log: { n: server.log?.n ?? 0, id: server.log?.id ?? new Uint8Array(32) }, at: Date.now() },
        group: { out: [], missed: [], names: { ...name, people: [] } },
      });
      if (!forced.ok) {
        throw new Error(forced.code);
      }
      server.forceSet(forced.set);
      server.tell({ type: "set", epoch: server.sets.at(-1)?.epoch ?? 0, set: encodeBase64url(forced.set), unopened: false });
    };
    expect(server.asked.filter((each) => each === "POST unopened")).toHaveLength(1);
    expect(server.unopened).toEqual([]);
    // nothing more while no newer set came, however often the phone runs
    bens.group.run();
    await pass(3000);
    expect(server.asked.filter((each) => each === "POST unopened")).toHaveLength(1);
    // a newer set that doesn't leave Ben out: Ben's phone says the word once more, and the object takes it
    await setOfAnas();
    await pass(3000);
    expect(server.unopened).toEqual([{ account: encodeBase64url(ben.account), epoch: lacking }]);
    // and only once, however often the phone runs or sets come
    bens.group.run();
    await pass(3000);
    expect(server.asked.filter((each) => each === "POST unopened")).toHaveLength(2);
    // the word made the next set due: Ana's hands the epoch on, and Ben reads what came from the invite on
    phone.group.run();
    await pass(1000);
    phone.group.send("Welcome");
    await pass(1000);
    bens.group.run();
    await pass(3000);
    expect(wordsOn(bens)).toEqual(["Hello", "Welcome"]);
  });

  test("after a lock-out the new card goes into a group the person is only invited to, before any join (rule 18)", async () => {
    const [ana, ben] = [new Person(core, "Ana"), new Person(core, "Ben")];
    const server = new GroupServer(core);
    const anas = groupsOf(core, server, ana, [ben]);
    lists.push(anas.groups);
    anas.groups.make("Book club", "Ana", [encodeBase64url(ben.account)]);
    await pass(2000);
    const bens = groupsOf(core, server, ben, [ana]);
    lists.push(bens.groups);
    bens.groups.start();
    await pass(2000);
    expect(bens.groups.view.invites).toHaveLength(1);
    // until the new card is in, the old one is Ben's newest there: a locked-out phone that kept its talk key could sign a join as Ben
    ben.lockOut();
    bens.nextCardAfterLockOut();
    bens.groups.walkCards();
    await pass(3000);
    const read = server.entries
      .map((entry) => core.decodeObject("chat-card", entry))
      .flatMap((each) =>
        each.ok && each.object.step === "own" && encodeBase64url(each.object.of as Uint8Array) === encodeBase64url(ben.account) ? [each.object] : [],
      );
    expect(read.map((each) => core.decodeObject("talk-card", each.card as Uint8Array)).map((each) => (each.ok ? each.object.rotations : -1))).toEqual([1]);
    expect(server.group?.invited.map((each) => encodeBase64url(each.account))).toEqual([encodeBase64url(ben.account)]);
    expect(server.group?.members).toHaveLength(1);
  });

  test("someone who left and is invited again is shown the invite", async () => {
    const [ana, ben] = [new Person(core, "Ana"), new Person(core, "Ben")];
    const server = new GroupServer(core);
    const anas = groupsOf(core, server, ana, [ben]);
    lists.push(anas.groups);
    const chat = anas.groups.make("Book club", "Ana", [encodeBase64url(ben.account)]);
    await pass(2000);
    const bens = groupsOf(core, server, ben, [ana]);
    lists.push(bens.groups);
    bens.groups.start();
    const stop = bens.groups.watch();
    await pass(2000);
    expect(bens.groups.join(chat ?? "", "Benji")).toBe(true);
    await pass(3000);
    const group = bens.groups.open(chat ?? "");
    await pass(1000);
    expect(group?.leave()).toBe(true);
    await pass(3000);
    // the group stays open on Ben's phone, as a screen that showed it holds it
    expect(server.group?.members).toHaveLength(1);
    expect(group?.view.stand).toBe("out");
    anas.groups.open(chat ?? "")?.invite(encodeBase64url(ben.account));
    await pass(3000);
    // Ben's list is read again, as the row's frame would have it read
    bens.groups.start();
    await pass(3000);
    expect(bens.groups.view.invites.map((each) => each.chat)).toEqual([chat]);
    // the card Ben's own entry put in is still Ben's newest there: the join goes alone (rule 39), as another own entry with it would be entry_broken
    expect(bens.groups.join(chat ?? "", "Benji")).toBe(true);
    await pass(3000);
    expect(server.group?.members).toHaveLength(2);
    group?.close();
    stop();
  });

  test("an invite shown is checked again once the group may have moved, so its count of others follows", async () => {
    const [ana, ben, cy, dee] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy"), new Person(core, "Dee")];
    const server = new GroupServer(core);
    const anas = groupsOf(core, server, ana, [ben, cy, dee]);
    lists.push(anas.groups);
    const chat = anas.groups.make(
      "Book club",
      "Ana",
      [ben, cy, dee].map((each) => encodeBase64url(each.account)),
    );
    await pass(2000);
    const dees = groupsOf(core, server, dee, [ana]);
    lists.push(dees.groups);
    dees.groups.start();
    await pass(2000);
    expect(dees.groups.view.invites[0]?.others).toBe(0);
    for (const person of [ben, cy]) {
      const theirs = groupsOf(core, server, person, [ana]);
      lists.push(theirs.groups);
      theirs.groups.start();
      await pass(2000);
      theirs.groups.join(chat ?? "", person === ben ? "Ben" : "Cy");
      await pass(3000);
    }
    expect(server.group?.members).toHaveLength(3);
    // the next read of the list within a minute of the check reads nothing again; one after it checks the invite again
    dees.groups.start();
    await pass(3000);
    expect(dees.groups.view.invites[0]?.others).toBe(0);
    await pass(61_000);
    dees.groups.start();
    await pass(3000);
    expect(dees.groups.view.invites[0]?.others).toBe(2);
    // while the list is on the screen the invite is held open, so the frames of its log check it again
    const stop = dees.groups.watch();
    dees.groups.start();
    await pass(61_000);
    dees.groups.start();
    await pass(3000);
    expect(dees.groups.held).toBe(1);
    stop();
    expect(dees.groups.held).toBe(0);
  });

  test("a message whose write the disk turned back after the send took it is said to be lost, once, and never sent", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = await joins(server, ben, [ana], "Benji");
    phone.group.send("One");
    await pass(1000);
    phone.shelf.room = phone.shelf.writes;
    let lost = 0;
    expect(phone.group.send("Two", [], undefined, () => (lost += 1))).toBe(true);
    await pass(1000);
    expect(lost).toBe(1);
    expect(phone.group.view.waiting).toEqual([]);
    phone.shelf.room = Number.POSITIVE_INFINITY;
    await pass(60_000);
    bens.group.run();
    await pass(1000);
    expect(lost).toBe(1);
    expect(wordsOn(bens)).toEqual(["One"]);
  });

  test("a read a write the store refused cut short is owed again: the message comes once the disk takes writes, with no frame or run to ask", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = await joins(server, ben, [ana], "Benji");
    phone.group.send("One");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    expect(wordsOn(bens)).toEqual(["One"]);
    // Ben's disk refuses every write while Ana's next message is read
    bens.shelf.room = bens.shelf.writes;
    phone.group.send("Two");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    expect(wordsOn(bens)).toEqual(["One"]);
    // the disk takes writes again: the reads the throw cut short are tried again at the run's next gap
    bens.shelf.room = Number.POSITIVE_INFINITY;
    await pass(60_000);
    expect(wordsOn(bens)).toEqual(["One", "Two"]);
  });
});
