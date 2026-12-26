// A chat after a lock-out made by a build from before chats (the chats spec, rules 16, 18 to 20 and 23): that build makes no talk card, so the chat waits until a
// device of the person's that makes talk keys makes the next one. Against a relay that does what the chats spec says (./test-server.ts), over the real crypto
// core: the other side seals nothing to the old card and its message waits, then goes once the new card is in; and the person's own updated device opens their
// older messages with the old record and puts its new card in before it sends.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { Phone } from "./test-phone.ts";
import { ChatServer, talkOf } from "./test-server.ts";
import { b64u } from "./test-world.ts";

const MINUTE = 60_000;

describe.skipIf(noPhoneCore)("a chat after a lock-out by a build that makes no talk card", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const live: Phone[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 26, 12, 0, 0));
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
  const started = async (phone: Phone): Promise<Phone> => {
    live.push(phone);
    phone.chat.start();
    await pass();
    return phone;
  };
  const serverWith = (...said: readonly string[]): ChatServer => {
    const server = new ChatServer(core);
    for (const [at, words] of said.entries()) {
      server.say(at % 2 === 0 ? server.world.other : server.world.me, words);
    }
    return server;
  };
  const waiting = (phone: Phone): readonly string[] => phone.chat.view.waiting.map(({ words, state }) => `${words}: ${state}`);
  const routes = (server: ChatServer): readonly string[] => server.tried.map(({ what }) => what);
  /** The cards each key set a message brought is sealed to, by account and number. */
  const setsSent = (server: ChatServer): readonly string[] =>
    server.tried
      .filter(({ what, body }) => what === "messages" && typeof body.set === "string")
      .flatMap(({ body }) => {
        const read = core.decodeObject("chat-keys", decodeBase64url(String(body.set)) ?? new Uint8Array());
        const to = read.ok ? (read.object.to as readonly { readonly account: Uint8Array; readonly rotations: number; readonly n: number }[]) : [];
        return to.map(({ account, rotations, n }) => `${b64u(account) === b64u(server.world.me.account) ? "me" : "other"} ${rotations}.${n}`);
      })
      .sort();

  test("the other side seals nothing to the old card while the chat waits, and brings the new one once their updated device made it", async () => {
    const server = serverWith("Hi");
    const phone = await started(new Phone(core, server));
    const { other } = server.world;
    const old = other.card.bytes;
    // Their older build locked a device out: the line goes on under a new identity, no card is made, and the chat was told.
    other.rotate();
    phone.pins = [other.known()];
    server.stand("waiting");
    await pass();
    phone.chat.send("Are you there?");
    await pass(10 * MINUTE);
    expect([routes(server), phone.stand, waiting(phone)]).toEqual([[], "waiting", ["Are you there?: waiting"]]);
    // The device held what passed before: nothing goes back, and nothing is sealed to it either.
    expect(b64u(phone.theirCard?.card ?? new Uint8Array())).toBe(b64u(old));

    // A device of theirs whose build makes talk keys starts, and makes the first card of the new identity, which this device then holds. Nothing in the chat
    // changes for it: the next look at growing gaps finds it.
    other.firstCard();
    phone.theirCard = { card: other.card.bytes, conflict: false };
    await pass(2 * MINUTE);
    expect(routes(server)).toEqual(["log"]);
    expect(phone.talks[0]?.made).toEqual(["brought entry"]);
    // The entry it brought states their count of lock-outs: the chat takes messages again, and the message goes at once, with no gap waited out.
    server.stand(null);
    await pass();
    expect(routes(server)).toEqual(["log", "messages"]);
    expect(setsSent(server)).toEqual(["me 0.1", "other 1.1"]);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Are you there?"], []]);
  });

  test("a message that waited long for a card goes as soon as the chat takes messages again, and one look waits at a time meanwhile", async () => {
    const server = serverWith("Hi");
    const phone = await started(new Phone(core, server));
    server.stand("waiting");
    await pass();
    phone.chat.send("Still there?");
    const asked = server.asked.length;
    await pass(10 * MINUTE);
    // at growing gaps, up to a minute: not a run with every turn
    expect(server.asked.length - asked).toBeLessThan(40);
    expect(vi.getTimerCount()).toBeLessThan(10);
    server.stand(null);
    await pass();
    expect(routes(server)).toEqual(["messages"]);
    expect([phone.shown, waiting(phone)]).toEqual([["Hi", "Still there?"], []]);
  });

  test.each([
    ["the count the pin states, as noted", "noted"],
    ["the statements kept with the pin", "kept"],
    ["the line served, where the pin keeps no statements", "served"],
    ["the line served, where the statements kept end elsewhere", "elsewhere"],
    ["nothing at all: the line served is held back", "withheld"],
  ] as const)("the other side seals nothing to the old card of an identity they left, even where the chat would take it, by %s", async (_, by) => {
    const server = serverWith("Hi");
    const phone = await started(new Phone(core, server));
    const { other } = server.world;
    // A chat that wasn't told yet, or a server that won't say: the pin this device follows names the new identity, and no card of it is held.
    other.rotate();
    const pin = other.known(other.line.length - 1, false);
    const pins = {
      noted: { ...pin, rotations: other.rotations },
      kept: other.known(),
      served: pin,
      elsewhere: { ...pin, line: other.line.slice(0, 1).map(({ bytes }) => bytes) },
      withheld: pin,
    };
    phone.pins = [by === "elsewhere" ? pin : pins[by]];
    if (by === "elsewhere") {
      // the log's checks take the pin as the note keeps it; only what is read for the count is out of place
      vi.spyOn(phone.lines, "newestPin").mockResolvedValue(pins.elsewhere);
    }
    const served = vi.spyOn(phone.lines, "otherLine");
    if (by === "withheld") {
      served.mockResolvedValue(undefined);
    }
    await pass();
    phone.chat.send("Old card?");
    await pass(10 * MINUTE);
    expect(setsSent(server).filter((name) => name.startsWith("other"))).not.toContain("other 0.1");
    expect(routes(server).filter((route) => route === "messages")).toEqual([]);
    expect(waiting(phone)).toEqual(["Old card?: waiting"]);
    // the count noted, or statements that end at the pin, need no read of their record
    expect(served.mock.calls.length > 0).toBe(by === "served" || by === "elsewhere" || by === "withheld");
  });

  test("the person's own updated device opens their older messages with the old record, and puts the card it makes in before it sends", async () => {
    const server = serverWith("Hi", "Hello");
    const { me } = server.world;
    const before = talkOf(core, me);
    // Their older build locked a device out, and this phone joined the account again: its chain has the new identity, no card is served, and the vault holds
    // the old record alone, whose box still opens through the links.
    me.rotate();
    server.stand("card_needed");
    const phone = new Phone(core, server);
    phone.talks = [before];
    phone.ownCard = undefined;
    await started(phone);
    expect(phone.shown).toEqual(["Hi", "Hello"]);
    phone.chat.send("Back");
    await pass(10 * MINUTE);
    expect([routes(server), waiting(phone)]).toEqual([[], ["Back: waiting"]]);

    // Its start makes the first card of the new identity (core/people/talk-keys.ts): the record joins the old one, and the card is served.
    me.firstCard();
    const made = talkOf(core, me);
    phone.talks = [before, made];
    phone.ownCard = { card: me.card.bytes, keys: made.keys };
    // the next look at growing gaps finds it, with nothing changed in the chat
    await pass(2 * MINUTE);
    expect(routes(server)).toEqual(["log"]);
    expect(made.made).toEqual(["own entry"]);
    server.stand(null);
    await pass();
    expect(routes(server)).toEqual(["log", "messages"]);
    expect(made.made).toEqual(["own entry", "set 2", "message"]);
    expect(before.made).toEqual([]);
    expect(setsSent(server)).toEqual(["me 1.1", "other 0.1"]);
    expect(phone.shown).toEqual(["Hi", "Hello", "Back"]);
  });
});
