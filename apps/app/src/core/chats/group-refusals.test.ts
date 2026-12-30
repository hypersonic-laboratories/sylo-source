// What a phone refuses in a group (the chats spec, rules 21, 23, 39, 44, 45 and 49), against an object that may be dishonest: a set from someone who may not
// make one, a set that doesn't hold and what comes after it, an epoch handed on from before an invite, a message naming an entry the log hasn't got or another
// one, a member's name that doesn't fit its hash, a line note that doesn't check, and refusals that would otherwise be answered again and again.
import type { SyloCrypto } from "@sylo/crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { GroupPhone, GroupServer, Person } from "./test-group.ts";

const GROUPS = "crypto-objects-groups";
const b64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const fill = (byte: number, length = 32): Uint8Array => new Uint8Array(length).fill(byte);

describe.skipIf(noPhoneCore)("a group refuses", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const phones: GroupPhone[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const phone of phones.splice(0)) {
      phone.group.close();
    }
    vi.useRealTimers();
  });
  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  const phoneOf = (server: GroupServer, person: Person, contacts: readonly Person[] = [], shelf?: GroupPhone["shelf"]): GroupPhone => {
    const phone = new GroupPhone(core, server, person, contacts, shelf);
    phones.push(phone);
    return phone;
  };
  /** Ana's group with Ben in it, and Cy invited but not joined. */
  const group = async (cyInvited = false) => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben, cy]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Ben" });
    await pass(1000);
    phone.group.send("Hello");
    await pass(1000);
    if (cyInvited) {
      phone.group.act({ kind: "invite", account: cy.account });
      await pass(1000);
    }
    bens.group.run();
    phone.group.run();
    await pass(1000);
    return { ana, ben, cy, server, phone, bens };
  };
  /** A set `by` signs at the log's newest entry, sealed to `to`, as a dishonest object would put it in. */
  const setBy = async (
    by: GroupPhone,
    server: GroupServer,
    name: { readonly name: string; readonly salt: Uint8Array; readonly n: number },
    to: readonly Person[],
    more: object = {},
  ) => {
    const made = await by.talk.group.makeGroupKeySet({
      ...{ newest: by.person.card.bytes, chat: server.chat, epoch: (server.sets.at(-1)?.epoch ?? 0) + 1, others: to.map((each) => each.card.bytes) },
      ...{ log: { n: server.log?.n ?? 0, id: server.log?.id ?? fill(0) }, at: Date.now() },
      group: { out: [], missed: [], names: { ...name, people: [] }, ...more },
    });
    if (!made.ok) {
      throw new Error(made.code);
    }
    return made.set;
  };
  /** A message `from` signs with the epoch's secret `secrets` holds, naming the log entry `log`. */
  const messageBy = (
    from: Person,
    server: GroupServer,
    secret: Uint8Array,
    epoch: number,
    log: { readonly n: number; readonly id: Uint8Array },
    words: string,
  ) => {
    const last = server.rows.at(-1);
    const sealed = core.runVector(GROUPS, "seal_chat_message", {
      ...{ chat: server.chat, epoch, from: from.account, card: { rotations: from.card.rotations, n: from.card.n }, id: fill(words.length, 16), count: 9 },
      ...{
        prev: fill(0),
        words,
        seen: { seq: last?.seq ?? 0, run: last?.run ?? fill(0) },
        log,
        at: Date.now(),
        secret,
        talk: from.card.talk,
        random: fill(1, 64),
      },
    });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    return {
      card: { rotations: from.card.rotations, n: from.card.n },
      count: 9,
      epoch,
      envelope: sealed.outputs.envelope as Uint8Array,
      id: fill(words.length, 16),
    };
  };
  const wordsOn = (phone: GroupPhone): readonly string[] =>
    phone.group.view.lines.map((line) => (line.shown.as === "words" ? line.shown.words : `(${line.shown.as})`));

  test("let go of for good while the core seals a message, which answers later, writes nothing more and sends nothing", async () => {
    const { server, phone } = await group();
    const talk = phone.talk.group;
    // the core answers the seal only when the test lets it, as a browser's key page answers by `postMessage`
    const seal = talk.sealGroupMessage.bind(talk);
    let give: (() => void) | undefined;
    talk.sealGroupMessage = (input) =>
      new Promise((resolve) => {
        give = () => resolve(seal(input));
      });
    const rows = server.rows.length;
    expect(phone.group.send("Late")).toBe(true);
    await pass();
    expect(give).toBeDefined();
    const writes = phone.shelf.writes;
    // the chats end here and begin anew on the same store, as after a lock-out
    phone.group.close(true);
    give?.();
    await pass(5000);
    expect([phone.shelf.writes, server.rows.length]).toEqual([writes, rows]);
    expect(phone.kept.waiting(server.chat).map(({ words, sealed }) => [words, sealed])).toEqual([["Late", undefined]]);
  });

  test("a set from someone taken out of the group, opened by nobody and sealed under by nobody", async () => {
    const { ben, server, phone, bens } = await group();
    const name = phone.group.head.name as NonNullable<GroupPhone["group"]["head"]["name"]>;
    phone.group.act({ kind: "remove", account: ben.account });
    await pass(1000);
    const rows = server.rows.length;
    server.forceSet(await setBy(bens, server, name, [phone.person]));
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.stand).toBe("broken");
    phone.group.send("Never sealed");
    await pass(5000);
    expect(server.rows).toHaveLength(rows);
    expect(ben.account).toBeDefined();
  });

  test("a set from someone only invited", async () => {
    const { cy, server, phone } = await group(true);
    const name = phone.group.head.name as NonNullable<GroupPhone["group"]["head"]["name"]>;
    const cys = new GroupPhone(core, server, cy, [phone.person]);
    server.forceSet(await setBy(cys, server, name, [phone.person]));
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.stand).toBe("broken");
    expect(phone.group.view.sendsNot).toBe("broken");
  });

  test("a set that doesn't hold stays a broken group after a new entry comes, and nothing is sealed under it", async () => {
    const { ana, server, phone, bens } = await group();
    const name = phone.group.head.name as NonNullable<GroupPhone["group"]["head"]["name"]>;
    // Ben's set leaves Ana out of `to`: it doesn't name the members
    server.forceSet(await setBy(bens, server, name, []));
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.stand).toBe("broken");
    bens.group.act({ kind: "name", me: "B" });
    await pass(2000);
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.stand).toBe("broken");
    const rows = server.rows.length;
    phone.group.send("Not sealed");
    await pass(5000);
    expect(server.rows).toHaveLength(rows);
    expect(ana.account).toBeDefined();
  });

  test("an epoch handed on from before the person's invite: the set doesn't hold", async () => {
    const { ben, server, phone, bens } = await group();
    const name = phone.group.head.name as NonNullable<GroupPhone["group"]["head"]["name"]>;
    // epoch 1 names Ana's make, before Ben's invite
    server.forceSet(await setBy(phone, server, name, [ben], { missed: [{ account: ben.account, epoch: 1 }] }));
    bens.group.run();
    await pass(1000);
    expect(bens.group.view.stand).toBe("broken");
    expect(bens.group.head.epochs.find((each) => each.epoch === 1)?.opens).not.toBe(true);
  });

  test("a message naming an entry the log hasn't got waits, and one naming another entry at a number the log has is refused", async () => {
    const { ben, server, phone } = await group();
    const epoch = server.sets.at(-1)?.epoch ?? 0;
    const secret = phone.talk.secrets.get(epoch) as Uint8Array;
    const n = server.log?.n ?? 0;
    server.inject(ben.account, { ...messageBy(ben, server, secret, epoch, { n: n + 3, id: fill(5) }, "From the future"), log: n + 3 });
    server.inject(ben.account, messageBy(ben, server, secret, epoch, { n, id: fill(6) }, "From a fork"));
    phone.group.run();
    await pass(1000);
    expect(wordsOn(phone).slice(-2)).toEqual(["(later)", "(unchecked)"]);
  });

  test("a member taken out writing under the epoch they were in, naming the entry after their removal", async () => {
    const { ben, server, phone } = await group();
    const epoch = server.sets.at(-1)?.epoch ?? 0;
    const secret = phone.talk.secrets.get(epoch) as Uint8Array;
    phone.group.act({ kind: "remove", account: ben.account });
    await pass(1000);
    server.inject(ben.account, { ...messageBy(ben, server, secret, epoch, { n: server.log?.n ?? 0, id: server.log?.id ?? fill(0) }, "Still here") });
    phone.group.run();
    await pass(1000);
    expect(wordsOn(phone).at(-1)).toBe("(unchecked)");
  });

  test("a member's own name that doesn't fit its hash is shown as no name", async () => {
    const { ben, server, phone } = await group();
    const epoch = server.sets.at(-1)?.epoch ?? 0;
    const secret = phone.talk.secrets.get(epoch) as Uint8Array;
    const n = (server.log?.n ?? 0) + 1;
    const said = (name: string) =>
      core.runVector(GROUPS, "seal_member_name", { chat: server.chat, account: ben.account, n, name, salt: fill(3, 16), secret, random: fill(4, 64) });
    const [real, other] = [said("Ben"), said("Someone else")];
    if (!real.ok || !other.ok) {
      throw new Error("no names");
    }
    const entry = core.runVector(GROUPS, "make_member_entry", {
      ...{ chat: server.chat, n, prev: server.log?.id ?? fill(0), of: ben.account, at: Date.now(), kind: "name", epoch },
      ...{ me: real.outputs.me as Uint8Array, self: other.outputs.sealed as Uint8Array },
      ...{ signer: { account: ben.account, rotations: ben.card.rotations, n: ben.card.n }, talk: ben.card.talk },
    });
    if (!entry.ok) {
      throw new Error(entry.code);
    }
    server.entries.push(entry.outputs.entry as Uint8Array);
    const checked = core.verifyGroupLog({ chat: server.chat, entries: [entry.outputs.entry as Uint8Array], from: server.log, first: [] });
    if (!checked.ok) {
      throw new Error(checked.code);
    }
    server.log = checked.log;
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.members.find((each) => each.account === b64(ben.account))?.ownName).toBeUndefined();
  });

  test("a line note that doesn't check leaves nobody out: a set that leaves someone out on it is sealed under by nobody", async () => {
    const { ana, server, phone, bens } = await group();
    const name = phone.group.head.name as NonNullable<GroupPhone["group"]["head"]["name"]>;
    server.notes = [{ account: b64(ana.account), statements: [b64(fill(9, 200))] }];
    server.forceSet(await setBy(bens, server, name, [], { out: [{ account: ana.account, n: 5, id: fill(8) }] }));
    phone.group.run();
    await pass(1000);
    expect(phone.group.head.notes).toEqual([]);
    expect(phone.group.view.sendsNot).toBe("note");
  });

  test("every message from the invite on is read, however short the pages are cut", async () => {
    const { server, phone, bens } = await group();
    for (const words of ["one", "two", "three", "four", "five"]) {
      phone.group.send(words);
      await pass(500);
    }
    server.pageCut = 2;
    bens.group.run();
    await pass(3000);
    expect(wordsOn(bens)).toEqual(["Hello", "one", "two", "three", "four", "five"]);
  });

  test("a stale contact line reads that contact's record alone, never another member's, and frames that come meanwhile read nothing more", async () => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana, cy]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Ben" });
    await pass(1000);
    phone.group.act({ kind: "admin", account: ben.account });
    phone.group.send("Hi");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    bens.group.act({ kind: "invite", account: cy.account });
    await pass(1000);
    const cys = phoneOf(server, cy, [ben]);
    cys.group.start();
    await pass();
    cys.group.act({ kind: "join", me: "Cy" });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    expect(server.group?.members).toHaveLength(3);
    // a contact's line moves on past what Ana's phone bears out
    phone.isStale = true;
    bens.group.act({ kind: "admin", account: cy.account });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.sendsNot).toBe("line");
    expect(phone.linesRead).toEqual([b64(ben.account)]);
    // three more entries, each read at once: the stale line is read again only at growing gaps, and never anyone's but the contact's
    for (const act of [
      () => bens.group.act({ kind: "rename", name: "A" }),
      () => bens.group.act({ kind: "rename", name: "B" }),
      () => cys.group.act({ kind: "leave" }),
    ]) {
      act();
      await pass(300);
      phone.group.run();
      await pass();
    }
    expect(phone.linesRead.every((each) => each === b64(ben.account))).toBe(true);
    expect(phone.linesRead.length).toBeLessThan(4);
  });

  test("a re-invite on a line started over, before this device linked again, waits; and passes once its pin moves", async () => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const benBefore = ben.twin("Ben before");
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben, cy]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    for (const person of [ben, cy]) {
      phone.group.act({ kind: "invite", account: person.account });
      await pass(1000);
      const theirs = phoneOf(server, person, person === cy ? [ana, benBefore] : [ana]);
      theirs.group.start();
      await pass();
      theirs.group.act({ kind: "join", me: person === cy ? "Cy" : "Ben" });
      await pass(1000);
      phone.group.run();
      await pass(1000);
    }
    const cys = phones.find((each) => each.person === cy) as GroupPhone;
    cys.group.run();
    await pass(1000);
    expect(cys.group.view.stand).toBe("member");
    // Ben starts his line over; Ana, who linked with him again, takes him out and invites him anew on it
    ben.startOver();
    // Ana's pins of Ben: his line before, then the one he began (rule 49 keeps the old one among the lines given)
    phone.contacts.unshift(benBefore);
    phone.group.act({ kind: "invite", account: ben.account });
    await pass(1000);
    expect(phone.group.view.steps).toEqual([]);
    cys.group.run();
    await pass(1000);
    expect(cys.group.view.stand).toBe("member");
    expect(cys.group.view.sendsNot).toBe("line");
    expect(cys.group.head.broken).not.toBe(true);
    // Cy links with Ben again: her pin moves to his new line, and the log passes
    cys.contacts.push(ben);
    cys.group.run();
    await pass(1000);
    expect(cys.group.view.sendsNot).toBeUndefined();
    expect(cys.group.head.log?.n).toBe(server.log?.n);
  });

  test("an out_of_step that says a lower count than the one known signs nothing anew", async () => {
    const { server, phone } = await group();
    const known = phone.group.head.sent.count;
    server.refusing.set("POST messages", { error: "out_of_step", more: { count: 0, hash: b64(fill(1)) }, times: 1 });
    phone.group.send("Again");
    await pass(3000);
    expect(phone.group.head.sent.count).toBeGreaterThanOrEqual(known);
    expect(phone.talk.made.filter((each) => each === "message")).toHaveLength(known + 1);
  });

  test("a send refused bad_set forever, and a step refused log_moved forever, go at growing gaps", async () => {
    const { ben, server, phone } = await group();
    server.refusing.set("POST messages", { error: "bad_set", more: { detail: "wrong_members" } });
    phone.group.send("Stuck");
    server.refusing.set("POST log", { error: "log_moved", more: { n: 1, id: b64(fill(0)) } });
    phone.group.act({ kind: "admin", account: ben.account });
    const asked = server.asked.length;
    await pass(60_000);
    const sends = server.asked.slice(asked).filter((each) => each === "POST messages").length;
    const steps = server.asked.slice(asked).filter((each) => each === "POST log").length;
    expect(sends).toBeGreaterThan(3);
    expect(sends).toBeLessThan(20);
    expect(steps).toBeGreaterThan(3);
    expect(steps).toBeLessThan(20);
  });

  test("a step answered no_pass asks for a new pass, and goes under it", async () => {
    const { ben, server, phone } = await group();
    server.refusing.set("POST log", { error: "no_pass", times: 1 });
    const passes = server.asked.filter((each) => each === "POST pass").length;
    phone.group.act({ kind: "admin", account: ben.account });
    await pass(3000);
    expect(server.asked.filter((each) => each === "POST pass").length).toBe(passes + 1);
    expect(server.group?.members.every((each) => each.admin)).toBe(true);
  });

  test("a join after a newer card of the person's: the card goes in first, as a step of its own, and the join is kept", async () => {
    const [ana, ben] = [new Person(core, "Ana"), new Person(core, "Ben")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana]);
    bens.nextCard();
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Ben" });
    await pass(3000);
    // the card went in, signed under the newest card, and the join is kept as its own step
    const cards = server.log?.accounts.find((each) => b64(each.account) === b64(ben.account))?.lines.at(-1);
    expect(cards !== undefined && "cards" in cards ? cards.cards.length : 0).toBe(2);
    // the invite's join key is held with the card the invite was sealed to, which signs nothing any more: the person needs a new invite (a core gap)
    expect(bens.group.view.steps).toEqual([expect.objectContaining({ kind: "join", failed: "invite_again" })]);
  });

  test("a join waiting for its card step fails with it when the card can't go, and no more card steps are made", async () => {
    const [ana, ben] = [new Person(core, "Ana"), new Person(core, "Ben")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana]);
    bens.nextCard();
    bens.group.start();
    await pass();
    server.refusing.set("POST log", { error: "bad_entry", more: { detail: "stale_card" }, times: 1 });
    bens.group.act({ kind: "join", me: "Ben" });
    await pass(5000);
    expect(bens.group.view.steps.map(({ kind, failed }) => `${kind} ${failed}`)).toEqual(["card stale_card", "join stale_card"]);
  });

  test("whatever is found broken stays so when a later entry checks", async () => {
    const { server, phone, bens } = await group();
    const last = server.rows.at(-1);
    if (last === undefined) {
      throw new Error("no message");
    }
    server.rows.push({ ...last, seq: last.seq + 1, run: fill(9), id: fill(9, 16) });
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.stand).toBe("broken");
    phone.group.act({ kind: "admin", account: bens.person.account });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.stand).toBe("broken");
    expect(phone.group.head.broken).toBe(true);
  });

  test("an epoch handed on in a set that somebody said didn't open counts as handed to nobody, and is handed again", async () => {
    const [ana, ben] = [new Person(core, "Ana"), new Person(core, "Ben")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    // a message between the invite and the join: its epoch is Ben's to be handed (rule 45)
    phone.group.send("Before you joined");
    await pass(1000);
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Ben" });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    phone.group.send("After");
    await pass(1000);
    const handedIn = (epoch: number) => {
      const read = core.decodeObject("chat-keys", server.sets.find((each) => each.epoch === epoch)?.set ?? fill(0));
      return read.ok ? ((read.object.missed ?? []) as readonly { readonly epoch: unknown }[]).map((each) => Number(each.epoch)) : [];
    };
    const third = server.sets.at(-1)?.epoch ?? 0;
    expect(handedIn(third)).toEqual([2]);
    server.unopenedSets.add(third);
    phone.group.run();
    await pass(1000);
    phone.group.send("Again");
    await pass(1000);
    expect(server.sets.at(-1)?.epoch).toBe(third + 1);
    expect(handedIn(third + 1)).toEqual([2]);
  });

  test("the last admin leaving names someone who isn't in the group any more: the next admin is the oldest join instead", async () => {
    const { cy, server, phone } = await group();
    phone.group.act({ kind: "leave", next: cy.account });
    await pass(1000);
    expect(server.group?.members).toHaveLength(1);
    expect(server.group?.members[0]?.admin).toBe(true);
  });

  test("a make answered wrong_time, its app started again before the retry, is still a make", async () => {
    const ana = new Person(core, "Ana");
    const server = new GroupServer(core);
    server.skew = 20 * 60_000;
    server.failed.push("GET pass");
    const phone = phoneOf(server, ana);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    server.refusing.set("POST log", { error: "bad_entry", more: { detail: "wrong_time", at: server.now }, times: 1 });
    server.failed.push("POST log");
    phone.group.start();
    await pass();
    phone.group.close();
    expect(server.log).toBeNull();
    const again = phoneOf(server, ana, [], phone.shelf);
    again.group.start();
    await pass(5000);
    expect(server.log?.n).toBe(2);
    expect(again.group.view.stand).toBe("member");
    expect(core satisfies SyloCrypto).toBeDefined();
  });
});
