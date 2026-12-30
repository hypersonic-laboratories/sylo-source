// One group on its people's phones (the chats spec, rules 38 to 50), against an honest object that checks each body with the core: making it, an invite and
// what is shown before joining, joining, a message with mentions read from the invite on, and each step taken up where it stopped when a request or its
// answer was lost, or the object's clock was off.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { groupCards } from "./group-log.ts";
import { GroupPhone, GroupServer, Person } from "./test-group.ts";

describe.skipIf(noPhoneCore)("a group", async () => {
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

  /** Lets every answer come, and `ms` go by. */
  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) {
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
  /** Ana's group, made on her phone, with Ben and Cy her contacts. */
  const made = async () => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const server = new GroupServer(core);
    const phone = phoneOf(server, ana, [ben, cy]);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass();
    return { ana, ben, cy, server, phone };
  };

  test("is made by one request, and nothing is asked under its pass before the make's answer", async () => {
    const { server, phone } = await made();
    expect(server.asked.slice(0, 2)).toEqual(["POST pass", "POST log"]);
    expect(server.log?.n).toBe(2);
    expect(server.sets.map((each) => each.epoch)).toEqual([1]);
    expect(phone.group.view).toMatchObject({ stand: "member", name: "Book club", admin: true, steps: [] });
    expect(phone.group.view.members).toEqual([expect.objectContaining({ admin: true, ownName: "Ana", gone: false })]);
  });

  test("invites a contact, who sees the group's name and who invited them, joins, and reads from the invite on", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.send("Before Ben");
    await pass();
    expect(server.rows).toHaveLength(1);
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    expect(phone.group.view.invited.map((each) => each.account)).toHaveLength(1);
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    expect(bens.group.view.stand).toBe("invited");
    expect(bens.group.head.invite?.name?.name).toBe("Book club");
    expect(bens.group.view.name).toBe("Book club");
    bens.group.act({ kind: "join", me: "Benji" });
    await pass(1000);
    expect(bens.group.view.stand).toBe("member");
    expect(server.group?.members).toHaveLength(2);
    // the join made a set due: Ana's next message brings it, sealed to Ben too, with his own name in it
    phone.group.send("Hi Ben", [encode(ben.account)]);
    await pass(1000);
    expect(server.sets.map((each) => each.epoch)).toEqual([1, 2]);
    expect(server.rows.at(-1)).toMatchObject({ parts: 1, mentions: [encode(ben.account)] });
    bens.group.run();
    await pass(1000);
    const words = bens.group.view.lines.map((line) => (line.shown.as === "words" ? line.shown.words : line.shown.as));
    expect(words).toEqual(["Hi Ben"]);
    expect(bens.group.view.lines[0]?.shown).toMatchObject({ mentions: [encode(ben.account)] });
    expect(bens.group.view.members.find((each) => each.account === encode(ana.account))?.ownName).toBe("Ana");
  });

  /** Ana's group with Ben in it, both phones up to date. */
  const joined = async () => {
    const world = await made();
    const { ana, ben, server, phone } = world;
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Benji" });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    return { ...world, bens };
  };
  const wordsOn = (phone: GroupPhone): readonly string[] =>
    phone.group.view.lines.map((line) => (line.shown.as === "words" ? line.shown.words : `(${line.shown.as})`));

  test("an invite whose answer was lost goes once: the log says it was taken", async () => {
    const { ben, server, phone } = await made();
    server.lost.push("POST log");
    phone.group.act({ kind: "invite", account: ben.account });
    await pass(5000);
    expect(server.group?.invited).toHaveLength(1);
    expect(server.asked.filter((each) => each === "POST log")).toHaveLength(3);
    expect(phone.group.view.steps).toEqual([]);
  });

  test("an invite whose request never got there goes again as it was signed", async () => {
    const { ben, server, phone } = await made();
    server.failed.push("POST log");
    phone.group.act({ kind: "invite", account: ben.account });
    await pass(5000);
    expect(server.group?.invited).toHaveLength(1);
    expect(phone.talk.made.filter((each) => each === "invite")).toHaveLength(1);
  });

  test("a step outlives the app: a phone started again on the same store sends it", async () => {
    const { ana, ben, cy, server, phone } = await made();
    server.failed.push("POST log");
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    phone.group.close();
    expect(server.group?.invited).toHaveLength(0);
    const again = new GroupPhone(core, server, ana, [ben, cy], phone.shelf);
    phones.push(again);
    again.group.start();
    await pass(5000);
    expect(server.group?.invited).toHaveLength(1);
    expect(again.group.view.steps).toEqual([]);
  });

  test("a join signed by a clock that is off is signed once more by the object's, and taken", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    server.skew = 20 * 60_000;
    // an object from before its pages carried its clock: the phone learns it from the refusal
    server.givesClock = false;
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Benji" });
    await pass(5000);
    expect(server.group?.members).toHaveLength(2);
    expect(bens.group.head.offset).toBeGreaterThan(19 * 60_000);
    expect(ben.account).toBeDefined();
  });

  test("a join is signed by the object's clock its page gave, with no retry, however far off the phone's is (rules 10 and 39)", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    server.skew = 45 * 60_000;
    const refusedBefore = server.wrongTimes;
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "join", me: "Benji" });
    await pass(5000);
    expect(server.group?.members).toHaveLength(2);
    expect(server.wrongTimes).toBe(refusedBefore);
    expect(bens.group.head.offset).toBeGreaterThan(44 * 60_000);
  });

  test("a message's alert is one body with a part for each other member, and each member's alert of the two opens on their phone (rule 50)", async () => {
    const { ana, ben, cy, server, phone } = await made();
    for (const person of [ben, cy]) {
      phone.group.act({ kind: "invite", account: person.account });
      await pass();
      const theirs = phoneOf(server, person, [ana]);
      theirs.group.start();
      await pass();
      theirs.group.act({ kind: "join", me: person === ben ? "Benji" : "Cyd" });
      await pass(1000);
    }
    expect(server.group?.members).toHaveLength(3);
    phone.group.send("Tuesday?");
    await pass(1000);
    const { alert } = server.rows.at(-1) as (typeof server.rows)[number];
    expect(alert.parts.map(({ account }) => account).sort()).toEqual([encode(ben.account), encode(cy.account)].sort());
    // the object's work (the chats spec, rule 50): a receiver's part and the one body, padded to 2304 bytes
    const alertOf = (part: Uint8Array): Uint8Array | undefined => {
      const of = (pad: number) => core.encodeCbor({ v: 1, part, body: alert.body, pad: new Uint8Array(pad) });
      const bare = of(0);
      const room = bare.ok ? 2304 - bare.bytes.length : -1;
      const sized = [room - 2, room - 1, room].filter((pad) => pad >= 0).map(of);
      return sized.flatMap((each) => (each.ok && each.bytes.length === 2304 ? [each.bytes] : []))[0];
    };
    const members = [ana, ben, cy].map(({ account }) => ({ account }));
    for (const person of [ben, cy]) {
      const part = alert.parts.find(({ account }) => account === encode(person.account))?.part ?? new Uint8Array();
      const sized = alertOf(part);
      expect(sized?.length).toBe(2304);
      const opened = core.runVector("crypto-objects-groups", "open_alert", {
        ...{ alert: sized ?? new Uint8Array(), account: person.account, rotations: person.card.rotations, n: person.card.n },
        ...{ secret: person.card.alert ?? new Uint8Array(), now: Date.now(), groups: [{ chat: server.chat, members }] },
        people: [{ account: ana.account, identity: ana.identity, rotations: ana.card.rotations, n: ana.card.n }],
      });
      expect(opened).toMatchObject({ ok: true, outputs: { words: "Tuesday?", chat: server.chat } });
    }
  });

  test("an invite is declined, and is no more", async () => {
    const { ana, ben, server, phone } = await made();
    phone.group.act({ kind: "invite", account: ben.account });
    await pass();
    const bens = phoneOf(server, ben, [ana]);
    bens.group.start();
    await pass();
    bens.group.act({ kind: "decline" });
    await pass(1000);
    expect(server.group?.invited).toHaveLength(0);
    expect(server.group?.members).toHaveLength(1);
  });

  test("an invite of someone who isn't a contact fails, and says so", async () => {
    const { server, phone } = await made();
    const stranger = new Person(core, "Dee");
    phone.group.act({ kind: "invite", account: stranger.account });
    await pass(1000);
    expect(server.group?.invited).toHaveLength(0);
    expect(phone.group.view.steps).toEqual([expect.objectContaining({ kind: "invite", failed: "not_contact" })]);
  });

  test("the last admin who leaves names the next first, in the same request", async () => {
    const { ana, server, phone } = await joined();
    phone.group.act({ kind: "leave" });
    await pass(1000);
    const members = server.group?.members ?? [];
    expect(members).toHaveLength(1);
    expect(members[0]?.admin).toBe(true);
    expect(members.some((each) => each.account.every((byte, at) => byte === ana.account[at]))).toBe(false);
    expect(phone.group.view.stand).toBe("out");
  });

  test("an admin takes a member out with the set that leaves them out, and renames the group with its set", async () => {
    const { ben, server, phone, bens } = await joined();
    phone.group.act({ kind: "remove", account: ben.account });
    await pass(1000);
    expect(server.group?.members).toHaveLength(1);
    expect(server.sets.at(-1)?.epoch).toBe(2);
    phone.group.act({ kind: "rename", name: "Reading club" });
    await pass(1000);
    expect(server.sets.at(-1)?.epoch).toBe(3);
    expect(phone.group.view.name).toBe("Reading club");
    bens.group.run();
    await pass(1000);
    expect(bens.group.view.stand).toBe("out");
  });

  test("a member gives themselves a new name, which the others read in the next set", async () => {
    const { ana, server, phone, bens } = await joined();
    bens.group.act({ kind: "name", me: "B" });
    await pass(1000);
    // sealed under the newest secret, which Ben gets in the next set
    expect(bens.group.view.steps).toEqual([expect.objectContaining({ kind: "name" })]);
    phone.group.send("Morning");
    await pass(1000);
    bens.group.run();
    await pass(2000);
    expect(bens.group.view.steps).toEqual([]);
    bens.group.send("Hi");
    await pass(1000);
    phone.group.run();
    await pass(1000);
    expect(server.rows).toHaveLength(2);
    expect(wordsOn(phone)).toEqual(["Morning", "Hi"]);
    const benOnAna = phone.group.view.members.find((each) => each.account !== encode(ana.account));
    expect(benOnAna?.ownName).toBe("B");
  });

  test("after a new card the person's own card entry goes in, and their messages go under it (rule 18)", async () => {
    const { ana, server, phone, bens } = await joined();
    phone.group.send("Before");
    await pass(1000);
    bens.nextCard();
    bens.group.act({ kind: "card" });
    await pass(1000);
    expect(bens.group.view.steps).toEqual([]);
    const cards = groupCardsOf(server, ana);
    expect(cards.map(({ rotations, n }) => `${rotations}.${n}`)).toEqual(["0.1", "0.2"]);
    // the next message is sealed to the new card: a set is due for it, and Ben reads under it
    phone.group.run();
    await pass(1000);
    phone.group.send("After");
    await pass(1000);
    bens.group.run();
    await pass(2000);
    expect(wordsOn(bens)).toEqual(["Before", "After"]);
    bens.group.send("Hi from the new card");
    await pass(1000);
    expect(server.rows.at(-1)?.card).toEqual({ rotations: 0, n: 2 });
  });

  test("a make its own object refuses is that step's last word, and nothing else is asked", async () => {
    const ana = new Person(core, "Ana");
    const server = new GroupServer(core);
    server.passRefusal = "no_contact";
    const phone = phoneOf(server, ana);
    phone.group.act({ kind: "make", name: "Book club", me: "Ana" });
    phone.group.start();
    await pass(5000);
    expect(phone.group.view.steps).toEqual([expect.objectContaining({ kind: "make", failed: "no_contact" })]);
    expect(server.asked).toEqual(["POST pass"]);
  });

  test("a message signed under a card its sender's newer card ended is refused; one under the newest card counts (rule 21)", async () => {
    const { ben, server, phone, bens } = await joined();
    bens.group.send("Under the first card");
    await pass(1000);
    const first = { ...ben.card };
    bens.nextCard();
    bens.group.act({ kind: "card" });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    phone.group.send("New set");
    await pass(1000);
    // the first card signs one more message after its end, and a dishonest object takes it
    const epoch = server.sets.at(-1)?.epoch ?? 0;
    const secret = phone.talk.secrets.get(epoch) as Uint8Array;
    const last = server.rows.at(-1);
    const sealed = core.runVector("crypto-objects-groups", "seal_chat_message", {
      ...{ chat: server.chat, epoch, from: ben.account, card: { rotations: first.rotations, n: first.n }, id: new Uint8Array(16).fill(7), count: 2 },
      ...{
        prev: server.rows[0]?.hash ?? new Uint8Array(32),
        words: "From a card that ended",
        seen: { seq: last?.seq ?? 0, run: last?.run ?? new Uint8Array(32) },
      },
      ...{
        log: { n: server.log?.n ?? 0, id: server.log?.id ?? new Uint8Array(32) },
        at: Date.now(),
        secret,
        talk: first.talk,
        random: new Uint8Array(64).fill(1),
      },
    });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    server.inject(ben.account, {
      card: { rotations: first.rotations, n: first.n },
      count: 2,
      epoch,
      envelope: sealed.outputs.envelope as Uint8Array,
      id: new Uint8Array(16).fill(7),
    });
    bens.group.send("Under the new card");
    await pass(1000);
    phone.group.run();
    await pass(2000);
    expect(wordsOn(phone)).toEqual(["Under the first card", "New set", "(unchecked)", "Under the new card"]);
  });

  test("a member takes back their own message for everyone, and a removal its sender didn't sign takes nothing away (rule 24)", async () => {
    const { server, phone, bens } = await joined();
    phone.group.send("Oops");
    await pass(1000);
    phone.group.send("Fine");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    expect(wordsOn(bens)).toEqual(["Oops", "Fine"]);
    const oops = phone.group.view.lines.find((line) => line.shown.as === "words" && line.shown.words === "Oops");
    expect(phone.group.remove(oops?.key ?? "")).toBe(true);
    expect(wordsOn(phone)).toEqual(["(removed)", "Fine"]);
    await pass(1000);
    expect(server.removals).toHaveLength(1);
    bens.group.run();
    await pass(1000);
    expect(wordsOn(bens)).toEqual(["(removed)", "Fine"]);
    // Ben can't take back Ana's message: a removal he signs of it is forced in by the object, and changes nothing
    const fine = server.rows[server.rows.length - 1];
    const forged = await bens.talk.makeRemoval({ newest: bens.person.card.bytes, chat: server.chat, id: fine?.id ?? new Uint8Array(16), at: Date.now() });
    if (!forged.ok) {
      throw new Error(forged.code);
    }
    server.force(fine?.seq ?? 0, forged.removal);
    phone.group.run();
    await pass(1000);
    expect(wordsOn(phone)).toEqual(["(removed)", "Fine"]);
    // a message that hasn't gone is taken back and never goes
    server.failed.push("POST messages", "POST messages", "POST messages");
    phone.group.send("Never");
    const never = phone.group.view.waiting.find((each) => each.words === "Never");
    expect(phone.group.remove(never?.key ?? "")).toBe(true);
    await pass(5000);
    expect(server.rows.some((row) => row.id.every((byte, at) => byte === (decodeKey(never?.key ?? "")[at] ?? -1)))).toBe(false);
  });

  test("a message taken back once it went, though its answer was lost, is taken back for everyone (rule 24)", async () => {
    const { server, phone, bens } = await joined();
    // the object takes it, and the answer never comes: the phone holds it sealed, as it went, to send again
    server.lost.push("POST messages");
    phone.group.send("Sent, unanswered");
    await pass();
    const sent = phone.group.view.waiting.find((each) => each.words === "Sent, unanswered");
    expect([server.rows.length > 0, sent !== undefined]).toEqual([true, true]);
    expect(phone.group.remove(sent?.key ?? "")).toBe(true);
    await pass(5000);
    expect(server.removals).toHaveLength(1);
    bens.group.run();
    await pass(1000);
    expect(wordsOn(bens).at(-1)).toBe("(removed)");
  });

  test("a message from someone the person blocked is kept and marked for the screen to fold (rule 51)", async () => {
    const { ben, server, phone, bens } = await joined();
    bens.group.send("Hello");
    await pass(1000);
    phone.blocked.add(encode(ben.account));
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.lines.at(-1)).toMatchObject({ blocked: true, shown: { as: "words", words: "Hello" } });
    expect(server.rows).toHaveLength(1);
  });

  test("an admin makes another admin", async () => {
    const { ben, server, phone } = await joined();
    phone.group.act({ kind: "admin", account: ben.account });
    await pass(1000);
    expect(server.group?.members.every((each) => each.admin)).toBe(true);
  });
  test("says who joined, who was made an admin and who was taken out, by the log, from the person's invite on", async () => {
    const { ana, ben, cy, server, phone, bens } = await joined();
    phone.group.act({ kind: "admin", account: ben.account });
    await pass(1000);
    phone.group.act({ kind: "invite", account: cy.account });
    await pass(1000);
    const cys = phoneOf(server, cy, [ana]);
    cys.group.start();
    await pass();
    cys.group.act({ kind: "join", me: "Cy" });
    await pass(1000);
    phone.group.act({ kind: "remove", account: cy.account });
    await pass(1000);
    bens.group.run();
    await pass(1000);
    const names = new Map([
      [encode(ana.account), "Ana"],
      [encode(ben.account), "Ben"],
      [encode(cy.account), "Cy"],
    ]);
    const said = (phone_: GroupPhone) => phone_.group.view.events.map((each) => `${each.kind} ${names.get(each.of)}`);
    expect(said(phone)).toEqual(["join Ben", "admin Ben", "join Cy", "remove Cy"]);
    // Ben was invited after the make: he is told of what came from his invite on, his own join first
    expect(said(bens)).toEqual(["join Ben", "admin Ben", "join Cy", "remove Cy"]);
    expect(phone.group.view.events.every((each) => each.by.length > 0 && each.at > 0)).toBe(true);
  });

  test("a report of a member's message carries theirs and the reporter's alone, with the cards that signed them (rule 51)", async () => {
    const { ana, cy, server, phone, bens } = await joined();
    phone.group.act({ kind: "invite", account: cy.account });
    await pass(1000);
    const cys = phoneOf(server, cy, [ana]);
    cys.group.start();
    await pass();
    cys.group.act({ kind: "join", me: "Cy" });
    await pass(1000);
    phone.group.run();
    await pass(1000);
    phone.group.send("From Ana");
    await pass(1000);
    for (const each of [cys, bens]) {
      each.group.run();
      await pass(1000);
    }
    cys.group.send("Cy one");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    bens.group.send("Ben one");
    await pass(1000);
    cys.group.run();
    await pass(1000);
    cys.group.send("Cy two");
    await pass(1000);
    bens.group.run();
    await pass(1000);
    expect(wordsOn(bens)).toEqual(["From Ana", "Cy one", "Ben one", "Cy two"]);
    const last = bens.group.view.lines.at(-1);
    const reported = bens.group.reported(last?.key ?? "");
    expect(reported?.account).toBe(encode(cy.account));
    expect(reported?.name).toBe(server.chat);
    expect(reported?.messages.map((each) => [each.words, each.mine])).toEqual([
      ["Cy one", false],
      ["Ben one", true],
      ["Cy two", false],
    ]);
    expect(reported?.short).toBe(false);
    // one card for each of the two, and none of Ana's
    expect(reported?.cards).toHaveLength(2);
    // the person's own message, and one that isn't there, report nothing
    expect(bens.group.reported(bens.group.view.lines.find((each) => each.mine)?.key ?? "")).toBeUndefined();
    expect(bens.group.reported("nothing")).toBeUndefined();
  });

  test("the last admin of a closed group leaves with a leave alone: a closed group takes no admin (rule 46)", async () => {
    const { server, phone } = await joined();
    server.closed = true;
    phone.group.send("Anyone?");
    await pass(1000);
    phone.group.run();
    await pass(1000);
    expect(phone.group.view.closed).toBe(true);
    const before = server.entries.length;
    phone.group.act({ kind: "leave" });
    await pass(1000);
    const added = server.entries.slice(before).map((entry) => core.decodeObject("chat-member", entry));
    expect(added.map((read) => (read.ok ? String(read.object.kind) : read.code))).toEqual(["leave"]);
  });

  test("a message the object refused for good says so, and goes when the person tries again", async () => {
    const { server, phone } = await joined();
    server.refusing.set("POST messages", { error: "too_large", times: 1 });
    phone.group.send("Try me");
    await pass(1000);
    const failed = phone.group.view.waiting.find((each) => each.words === "Try me");
    expect(failed?.failed).toBe("too_large");
    phone.group.retry(failed?.key ?? "");
    expect(phone.group.view.waiting.find((each) => each.words === "Try me")?.failed).toBeUndefined();
    await pass(1000);
    phone.group.run();
    await pass(1000);
    expect(wordsOn(phone)).toContain("Try me");
    expect(phone.group.view.waiting).toEqual([]);
  });
});

/** The cards the object's log holds of whoever isn't `not`. */
function groupCardsOf(server: GroupServer, not: Person): readonly { readonly rotations: number; readonly n: number }[] {
  return groupCards(server.core, server.log).filter((each) => !each.account.every((byte, at) => byte === not.account[at]));
}

const decodeKey = (key: string): Uint8Array => Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
const encode = (bytes: Uint8Array): string => Buffer64.encode(bytes);
const Buffer64 = {
  encode: (bytes: Uint8Array): string =>
    btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", ""),
};
