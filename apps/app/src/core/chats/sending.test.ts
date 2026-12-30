// What a phone sends in a chat (./sending.ts), against a relay that does what the chats spec says (./test-server.ts) and over the real crypto core: the entries
// and the key set that go first, each message kept sealed before it goes and sent once, what stands on the screen meanwhile, and that nothing is "sent" on
// the chat's word alone.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { Phone, type PhoneOptions } from "./test-phone.ts";
import { ChatServer, refusal } from "./test-server.ts";
import { b64u } from "./test-world.ts";

const MINUTE = 60_000;

describe.skipIf(noPhoneCore)("sending in a chat", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const live: Phone[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const phone of live.splice(0)) {
      phone.chat.stop();
    }
    vi.useRealTimers();
  });

  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 24; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  const opened = async (server: ChatServer, options?: PhoneOptions): Promise<Phone> => {
    const phone = new Phone(core, server, options);
    live.push(phone);
    phone.chat.start();
    await pass();
    return phone;
  };
  /** The same phone, its app started again. */
  const again = async (phone: Phone, server: ChatServer): Promise<Phone> => {
    phone.chat.stop();
    return await opened(server, { shelf: phone.shelf });
  };
  const serverWith = (...said: readonly string[]): ChatServer => {
    const server = new ChatServer(core);
    for (const [at, words] of said.entries()) {
      server.say(at % 2 === 0 ? server.world.other : server.world.me, words);
    }
    return server;
  };
  /** What waits on the screen: each message's words and how it stands. */
  const waiting = (phone: Phone): readonly string[] => phone.chat.view.waiting.map(({ words, state }) => `${words}: ${state}`);
  const routes = (server: ChatServer): readonly string[] => server.tried.map(({ what }) => what);
  const messages = (server: ChatServer) => server.tried.filter(({ what }) => what === "messages").map(({ body }) => body);

  test("never sends a message the person took back while the core was sealing it, which answers later", async () => {
    const server = serverWith("Hi", "Hello");
    const phone = await opened(server);
    const [talk] = phone.talks;
    if (talk === undefined) {
      throw new Error("no talk secrets");
    }
    // the core answers the seal only when the test lets it, as a browser's key page answers by `postMessage`
    const seal = talk.sealMessage.bind(talk);
    let give: (() => void) | undefined;
    talk.sealMessage = (input) =>
      new Promise((resolve) => {
        give = () => resolve(seal(input));
      });
    expect(phone.chat.send("Never mind")).toBe(true);
    await pass();
    expect(give).toBeDefined();
    const id = phone.chat.view.waiting[0]?.id ?? new Uint8Array();
    phone.chat.remove(id);
    expect(waiting(phone)).toEqual([]);
    give?.();
    await pass(MINUTE);
    expect([messages(server), waiting(phone), phone.shown]).toEqual([[], [], ["Hi", "Hello"]]);
    expect(phone.kept.waiting(server.world.pair.chat)).toEqual([]);
  });

  test("opens a chat nobody wrote in: both people's entries, then a key set with the first message, which is sent once the chain holds it", async () => {
    const server = ChatServer.empty(core);
    const phone = await opened(server);
    expect([phone.stand, phone.shown]).toEqual(["whole", []]);
    expect(phone.chat.send("Hi Ben")).toBe(true);
    expect(waiting(phone)).toEqual(["Hi Ben: sending"]);
    await pass();
    expect(routes(server)).toEqual(["log", "log", "messages"]);
    const [first] = messages(server);
    expect(first).toMatchObject({ epoch: 1, count: 1, log: 2 });
    expect(typeof first?.set).toBe("string");
    expect([phone.stand, phone.shown, waiting(phone)]).toEqual(["whole", ["Hi Ben"], []]);
    expect(phone.talks[0]?.made).toEqual(["own entry", "brought entry", "set 1", "message"]);
    // each request carries the pass and the body's type, and nothing else: no account, no device, no token and no cookie
    expect(new Set(server.tried.map(({ headers }) => headers.join(",")))).toEqual(new Set(["content-type,sylo-pass"]));
    expect(JSON.stringify(server.tried)).not.toMatch(/Hi Ben/);
  });

  test("sends under the set there is, each message once and in order, each going on from the one before", async () => {
    const server = serverWith("Hi", "Hello");
    const phone = await opened(server);
    expect([phone.chat.send("One"), phone.chat.send("Two"), phone.chat.send("Three")]).toEqual([true, true, true]);
    await pass();
    expect(phone.shown).toEqual(["Hi", "Hello", "One", "Two", "Three"]);
    expect(messages(server).map(({ count, epoch, set }) => [count, epoch, set])).toEqual([
      [2, 1, undefined],
      [3, 1, undefined],
      [4, 1, undefined],
    ]);
    expect(routes(server)).toEqual(["messages", "messages", "messages"]);
    expect(waiting(phone)).toEqual([]);
  });

  test("takes nothing blank or too long, and nothing where it can't keep it", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    expect([phone.chat.send(""), phone.chat.send("  \n "), phone.chat.send("a".repeat(4001)), phone.chat.send("😀".repeat(4000))]).toEqual([
      false,
      false,
      false,
      true,
    ]);
    phone.kept.close();
    expect(phone.chat.send("Lost")).toBe(false);
  });

  test("says a message is lost where the disk turns its write back after the send took it, and nothing of it is sent", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    await pass(1000);
    const sent = messages(server).length;
    phone.shelf.room = phone.shelf.writes;
    let lost = 0;
    expect(phone.chat.send("Back in the box", undefined, () => (lost += 1))).toBe(true);
    await pass(1000);
    expect(lost).toBe(1);
    expect(waiting(phone)).toEqual([]);
    phone.shelf.room = Number.POSITIVE_INFINITY;
    await pass(60_000);
    expect(lost).toBe(1);
    expect(messages(server)).toHaveLength(sent);
  });

  test("says nothing is lost where a later write holds the message whose own write was turned back", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    await pass(1000);
    // the disk turns back the next write alone: the one the second send makes holds both messages
    const before = messages(server).length;
    phone.shelf.refused = phone.shelf.writes + 1;
    let lost = 0;
    expect(phone.chat.send("One", undefined, () => (lost += 1))).toBe(true);
    expect(phone.chat.send("Two", undefined, () => (lost += 1))).toBe(true);
    await pass(60_000);
    expect(lost).toBe(0);
    // both go, each once
    expect(messages(server)).toHaveLength(before + 2);
    expect(waiting(phone)).toEqual([]);
  });

  test("keeps a message that can't go now: waiting, tried again at growing gaps with the very same request, and sent once there is an answer", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    server.answer = (what) => (what === "messages" ? Response.error() : undefined);
    phone.chat.send("Are you there?");
    await pass();
    expect(waiting(phone)).toEqual(["Are you there?: waiting"]);
    // what went was kept sealed before it went: the next start sends that, and no other
    const [kept] = phone.kept.waiting(server.world.pair.chat);
    expect(b64u(kept?.sealed?.envelope ?? new Uint8Array())).toBe(server.tried[0]?.body.envelope);
    await pass(10 * 1000);
    const tries = messages(server);
    expect(tries.length).toBeGreaterThan(2);
    expect(tries.length).toBeLessThan(8);
    expect(new Set(tries.map((body) => JSON.stringify(body))).size).toBe(1);
    server.answer = undefined;
    await pass(MINUTE);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Are you there?"], []]);
    expect(new Set(messages(server).map((body) => JSON.stringify(body))).size).toBe(1);
    expect(server.world.rows).toHaveLength(2);
  });

  test("goes on the next start with the request it kept, and is in the chat once though the first answer was lost", async () => {
    const server = serverWith("Hi");
    const first = await opened(server);
    server.loses("messages");
    first.chat.send("Once");
    // the chat took it, and its answer never came; the app ends before it asks again
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    first.chat.stop();
    server.end();
    expect(server.world.rows).toHaveLength(2);
    const phone = await again(first, server);
    await pass(MINUTE);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Once"], []]);
    expect(server.world.rows).toHaveLength(2);
    // the chain it read holds it: nothing is asked again
    expect(messages(server)).toHaveLength(1);
  });

  test("asks again with the same request where an answer was lost, and the chat gives the first answer again and stores nothing", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    server.end();
    server.answer = (what) => (what === "live" || what.startsWith("messages?") ? Response.error() : undefined);
    server.loses("messages");
    phone.chat.send("Once");
    await pass(MINUTE);
    // asked again, and given the first answer: it is taken, and the chain that would show it can't be read yet
    expect(server.world.rows).toHaveLength(2);
    expect(waiting(phone)).toEqual(["Once: sending"]);
    expect(phone.kept.waiting(server.world.pair.chat)[0]?.taken).toBe(2);
    server.answer = undefined;
    await pass(MINUTE);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Once"], []]);
    expect(server.world.rows).toHaveLength(2);
    const sent = messages(server);
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent.map((body) => JSON.stringify(body))).size).toBe(1);
  });

  test("signs the same words again under the same id where the chat stored nothing: another device of the person's wrote meanwhile", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { world } = server;
    // a message of another of the person's devices that this one hasn't heard of yet
    world.take(world.message(world.me, "From my laptop"));
    phone.chat.send("From my phone");
    await pass();
    const [one, two] = messages(server);
    expect([one?.id === two?.id, one?.envelope === two?.envelope, one?.count, two?.count]).toEqual([true, false, 1, 2]);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "From my laptop", "From my phone"], []]);
    expect(world.rows.filter(({ id }) => b64u(id) === one?.id)).toHaveLength(1);
  });

  test.for(["day_full", "read_only", "chat_full"])("fails for good on %s, says why, and goes again when it is tried again, as it was sealed", async (code) => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    server.answer = (what) => (what === "messages" ? refusal(code as "day_full") : undefined);
    phone.chat.send("Tomorrow then");
    await pass(MINUTE);
    expect(waiting(phone)).toEqual(["Tomorrow then: failed"]);
    expect(messages(server)).toHaveLength(1);
    server.answer = undefined;
    const [failed] = phone.chat.view.waiting;
    phone.chat.retry(failed?.id ?? new Uint8Array());
    await pass();
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Tomorrow then"], []]);
    const [one, two] = messages(server);
    expect(one).toEqual(two);
  });

  test("marks what waited as not sent when the other person's account is gone, and sends nothing more there", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    server.answer = (what) => (what === "messages" ? Response.error() : undefined);
    phone.chat.send("Still there?");
    await pass();
    server.answer = undefined;
    server.goes();
    await pass(MINUTE);
    expect(waiting(phone)).toEqual(["Still there?: failed"]);
    expect(phone.kept.waiting(server.world.pair.chat)[0]?.failed).toBe("gone");
    const tried = messages(server).length;
    await pass(5 * MINUTE);
    expect(messages(server)).toHaveLength(tried);
  });

  test("shows nothing as sent on the chat's word: an answer that names a place the chain doesn't have it at, or that names another's message", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const other = server.world.at(1);
    for (const said of [
      { seq: 9, at: 1, run: b64u(new Uint8Array(32)) },
      { seq: other.seq, at: other.at, run: b64u(other.run) },
    ]) {
      server.answer = (what) => (what === "messages" ? Response.json(said) : undefined);
      phone.chat.send(`Seq ${said.seq}`);
      await pass(MINUTE);
    }
    expect(phone.shown).toEqual(["Hi"]);
    expect(waiting(phone)).toEqual(["Seq 9: sending", "Seq 1: sending"]);
    expect(phone.chat.view.waiting.every(({ id }) => phone.kept.waiting(server.world.pair.chat).some((each) => b64u(each.id) === b64u(id)))).toBe(true);
    expect(server.world.rows).toHaveLength(1);
  });

  test("shows nothing as sent on the chat's word that names another message of the person's own, from another of their devices", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { world } = server;
    server.answer = (what) => {
      if (what !== "messages") {
        return;
      }
      // the chat stores another device's message and answers with its place, and not this one
      const laptop = world.take(world.message(world.me, "From my laptop"));
      server.answer = (asked) => (asked === "messages" ? Response.json({ seq: laptop.seq, at: laptop.at, run: b64u(laptop.run) }) : undefined);
      return Response.json({ seq: laptop.seq, at: laptop.at, run: b64u(laptop.run) });
    };
    phone.chat.send("From my phone");
    await pass(MINUTE);
    server.end();
    await pass(MINUTE);
    expect(phone.shown).toEqual(["Hi", "From my laptop"]);
    expect(waiting(phone)).toEqual(["From my phone: sending"]);
  });

  test("shows nothing as sent that the chain holds under its id and can't check: the row names another log entry than the message", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    server.rowLog = (log) => log - 1;
    phone.chat.send("Checked?");
    await pass(MINUTE);
    expect(phone.shown).toEqual(["Hi", "(unchecked)"]);
    expect(waiting(phone)).toEqual(["Checked?: sending"]);
  });

  test("asks for a little time while a message is on its way, and lets go once it has an answer", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const held = server.hold("messages");
    phone.chat.send("Locking now");
    await pass();
    expect(phone.keeps.some((holding) => holding())).toBe(true);
    const rechecks = phone.presence.rechecks;
    held.give();
    await pass();
    expect(phone.keeps.some((holding) => holding())).toBe(false);
    expect(phone.presence.rechecks).toBeGreaterThan(rechecks);
    expect(phone.shown).toEqual(["Hi", "Locking now"]);
  });

  test("takes back a message the chat holds, for everyone: removed at once, and by the chat's removal after", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    phone.chat.send("Oops");
    await pass();
    const id = server.world.at(2).id;
    const held = server.hold("removals");
    phone.chat.remove(id);
    expect(phone.chat.view.removing.has(b64u(id))).toBe(true);
    await pass();
    held.give();
    await pass();
    expect(phone.shown).toEqual(["Hi", "(removed)"]);
    expect(server.world.at(2).removal).toBeDefined();
    expect(server.world.at(2).envelope).toBeUndefined();
    expect(phone.kept.removing(server.world.pair.chat)).toEqual([]);
  });

  test("lets go of a message that never went, and takes back for everyone one that may have", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const card = phone.ownCard;
    phone.ownCard = undefined;
    phone.chat.send("Never sealed");
    await pass();
    const [unsealed] = phone.chat.view.waiting;
    phone.chat.remove(unsealed?.id ?? new Uint8Array());
    await pass();
    expect([waiting(phone), routes(server)]).toEqual([[], []]);
    phone.ownCard = card;
    server.answer = (what) => (what === "messages" ? Response.error() : undefined);
    phone.chat.send("Maybe sent");
    await pass();
    const [maybe] = phone.chat.view.waiting;
    phone.chat.remove(maybe?.id ?? new Uint8Array());
    server.answer = undefined;
    await pass(MINUTE);
    expect([waiting(phone), phone.shown]).toEqual([[], ["Hi"]]);
    expect(routes(server).filter((each) => each !== "messages")).toEqual(["removals"]);
    expect(phone.kept.removing(server.world.pair.chat)).toEqual([]);
  });

  test("takes back nothing of the other person's", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    phone.chat.remove(server.world.at(1).id);
    await pass();
    expect([routes(server), phone.shown, phone.chat.view.removing.size]).toEqual([[], ["Hi"], 0]);
  });

  test("makes the next key set when the other person's card changed in the log, and seals under it", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { other } = server.world;
    other.nextCard();
    server.enter(other);
    phone.theirCard = { card: other.card.bytes, conflict: false };
    await pass();
    phone.chat.send("New keys");
    await pass();
    expect(messages(server).map(({ epoch, set }) => [epoch, typeof set])).toEqual([[2, "string"]]);
    expect(phone.shown).toEqual(["Hi", "New keys"]);
  });

  test("brings the other person's newer card into the log first, and seals to no card before it", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { other } = server.world;
    other.nextCard();
    phone.theirCard = { card: other.card.bytes, conflict: false };
    phone.chat.send("Your new phone?");
    await pass();
    expect(routes(server)).toEqual(["log", "messages"]);
    expect(phone.talks[0]?.made).toEqual(["brought entry", "set 2", "message"]);
    expect(phone.shown).toEqual(["Hi", "Your new phone?"]);
  });

  test("seals to no card of theirs older than the one it holds, though the log holds the newer one only past the pin", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { other } = server.world;
    other.restate();
    other.nextCard();
    phone.theirCard = { card: other.card.bytes, conflict: false };
    phone.chat.send("Past the pin");
    await pass(MINUTE);
    expect(routes(server)).toEqual(["log"]);
    expect(phone.talks[0]?.made).toEqual(["brought entry"]);
    expect(waiting(phone)).toEqual(["Past the pin: waiting"]);
    expect(phone.follows.length).toBeGreaterThan(0);
  });

  test("seals to no older card of theirs where the log holds a newer one past the pin, whatever card it holds of them", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { other } = server.world;
    const held = phone.theirCard;
    // they locked a phone out and their new phone put its card in; this phone's pin and the card it holds are of before
    other.restate();
    other.nextCard();
    server.enter(other);
    phone.theirCard = held;
    await pass();
    phone.chat.send("To your new phone?");
    await pass(MINUTE);
    expect([routes(server), phone.talks[0]?.made, waiting(phone)]).toEqual([[], [], ["To your new phone?: waiting"]]);
    expect(phone.follows.length).toBeGreaterThan(0);
  });

  test("goes on after a run that threw, and sends what waited", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { other } = server.world;
    other.nextCard();
    phone.theirCard = { card: other.card.bytes, conflict: false };
    const read = phone.lines.otherLine.bind(phone.lines);
    let throws = 1;
    phone.lines.otherLine = async (pair) => {
      if (throws > 0) {
        throws -= 1;
        throw new Error("the store lost a part");
      }
      return await read(pair);
    };
    phone.chat.send("Again");
    await pass(MINUTE);
    expect([throws, phone.shown, waiting(phone)]).toEqual([0, ["Hi", "Again"], []]);
  });

  test.for([
    { said: "a hash that isn't 32 bytes", count: 1, hash: "AAAA" },
    { said: "a count lower than the one known", count: 0, hash: b64u(new Uint8Array(32)) },
    { said: "no hash", count: 1, hash: undefined },
  ])("takes no out_of_step with $said: the same request waits and goes again, and nothing is signed anew", async ({ count, hash }) => {
    const server = serverWith("Hi", "Hello");
    const phone = await opened(server);
    server.answer = (what) =>
      what === "messages" ? Response.json({ error: "out_of_step", count, ...(hash === undefined ? {} : { hash }) }, { status: 409 }) : undefined;
    phone.chat.send("Steady");
    await pass(10 * 1000);
    expect(waiting(phone)).toEqual(["Steady: waiting"]);
    expect(phone.talks[0]?.made.filter((each) => each === "message")).toHaveLength(1);
    server.answer = undefined;
    await pass(MINUTE);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Hello", "Steady"], []]);
    expect(new Set(messages(server).map((body) => body.envelope)).size).toBe(1);
  });

  test("asks at growing gaps where the chat keeps saying the set is old, and not with every change its reading makes", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    let posts = 0;
    server.answer = (what) => {
      if (what !== "messages") {
        return;
      }
      posts += 1;
      // past this many the test stops what would be a loop with no gap, so that it fails and doesn't hang
      return posts > 60 ? Response.error() : refusal("old_set");
    };
    phone.chat.send("Old set?");
    await pass(MINUTE);
    expect(posts).toBeLessThan(20);
    expect(waiting(phone)).toEqual(["Old set?: sending"]);
  });

  test("sends the same request again where the chain shows another message at the place the chat named", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const other = server.world.at(1);
    server.answer = (what) => (what === "messages" ? Response.json({ seq: other.seq, at: other.at, run: b64u(other.run) }) : undefined);
    phone.chat.send("Really sent?");
    await pass(MINUTE);
    const tries = messages(server).length;
    expect(tries).toBeGreaterThan(1);
    expect(tries).toBeLessThan(12);
    server.answer = undefined;
    await pass(2 * MINUTE);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Really sent?"], []]);
    expect(new Set(messages(server).map((body) => body.envelope)).size).toBe(1);
  });

  test("puts the person's own new card in before it sends, after a lock-out of theirs elsewhere", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { me } = server.world;
    me.nextCard();
    phone.talks = [...phone.talks, (await import("./test-server.ts")).talkOf(core, me)];
    phone.ownCard = { card: me.card.bytes, keys: phone.talks[1]?.keys ?? phone.talks[0]?.keys ?? never() };
    phone.chat.send("New card");
    await pass();
    expect(routes(server)).toEqual(["log", "messages"]);
    expect(phone.talks[1]?.made).toEqual(["own entry", "set 2", "message"]);
    expect(phone.shown).toEqual(["Hi", "New card"]);
  });

  test("seals nothing to a contact with no card: only the person's own entry goes in, and the message waits", async () => {
    const server = ChatServer.empty(core);
    const phone = await opened(server);
    phone.theirCard = { conflict: false };
    phone.chat.send("Hello?");
    await pass(MINUTE);
    expect(routes(server)).toEqual(["log"]);
    expect(waiting(phone)).toEqual(["Hello?: waiting"]);
    phone.theirCard = { card: server.world.other.card.bytes, conflict: false };
    phone.chat.retry(phone.chat.view.waiting[0]?.id ?? new Uint8Array());
    await pass();
    expect(routes(server)).toEqual(["log", "log", "messages"]);
    expect(phone.shown).toEqual(["Hello?"]);
  });

  test("seals nothing to a contact whose cards conflict, nor while the chat says to link again", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    phone.theirCard = { card: server.world.other.card.bytes, conflict: true };
    phone.chat.send("Conflict");
    await pass(MINUTE);
    expect(routes(server)).toEqual([]);
    phone.theirCard = { card: server.world.other.card.bytes, conflict: false };
    phone.isMismatched = true;
    phone.chat.retry(phone.chat.view.waiting[0]?.id ?? new Uint8Array());
    await pass(MINUTE);
    expect([routes(server), phone.stand, waiting(phone)]).toEqual([[], "link_again", ["Conflict: waiting"]]);
    phone.isMismatched = false;
    phone.chat.retry(phone.chat.view.waiting[0]?.id ?? new Uint8Array());
    await pass(MINUTE);
    expect(phone.shown).toEqual(["Hi", "Conflict"]);
  });

  test("waits while the chat waits for the other person, and goes when it stops", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    server.stand("waiting");
    await pass();
    phone.chat.send("Later");
    await pass(MINUTE);
    expect([routes(server), waiting(phone)]).toEqual([[], ["Later: waiting"]]);
    server.stand(null);
    await pass(MINUTE);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Later"], []]);
  });

  test("signs nothing under a card that isn't the account's newest", async () => {
    const server = serverWith("Hi");
    const phone = await opened(server);
    const { me } = server.world;
    const was = me.card.bytes;
    me.nextCard();
    // the record names a newer card than the secrets here: the core is shown it as the newest, and signs nothing with keys that aren't its
    phone.ownCard = { card: me.card.bytes, keys: phone.talks[0]?.keys ?? never() };
    phone.chat.send("Old card");
    await pass(MINUTE);
    expect([routes(server), waiting(phone)]).toEqual([[], ["Old card: sending"]]);
    expect(b64u(was)).not.toBe(b64u(me.card.bytes));
  });
});

function never(): never {
  throw new Error("not in the tests");
}
