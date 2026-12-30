// One chat open on a phone, against a relay that does what the chats spec says and is as busy as one can be (./test-server.ts): what a phone reads and in what
// order, what stands on the screen meanwhile, and that every message is there once and in its place, whatever came late, twice, or not at all.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { chatCalls } from "./chat-calls.ts";
import { Phone, type PhoneOptions } from "./test-phone.ts";
import { ChatServer, EDGE, refusal, talkOf } from "./test-server.ts";
import { b64u, World } from "./test-world.ts";

const MINUTE = 60_000;

describe.skipIf(noPhoneCore)("a chat that is open", async () => {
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

  /** Lets every answer come, and `ms` go by. */
  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  const serverWith = (...said: readonly string[]): ChatServer => {
    const server = new ChatServer(core);
    for (const [at, words] of said.entries()) {
      server.say(at % 2 === 0 ? server.world.other : server.world.me, words);
    }
    return server;
  };
  const phoneOn = (server: ChatServer, options?: PhoneOptions): Phone => {
    const phone = new Phone(core, server, options);
    live.push(phone);
    return phone;
  };
  const opened = async (server: ChatServer, options?: PhoneOptions): Promise<Phone> => {
    const phone = phoneOn(server, options);
    phone.chat.start();
    await pass();
    return phone;
  };
  /** The same phone, its app started again. */
  const again = (phone: Phone, server: ChatServer): Phone => {
    phone.chat.stop();
    return phoneOn(server, { shelf: phone.shelf });
  };

  test("takes frames in the order they came while the core opens a message later, and the chain holds", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    const [talk] = phone.talks;
    if (talk === undefined) {
      throw new Error("no talk secrets");
    }
    // the core answers each open only when the test lets it, as a browser's key page answers by `postMessage`
    const open = talk.openMessage.bind(talk);
    const waits: (() => void)[] = [];
    talk.openMessage = (input) =>
      new Promise((resolve) => {
        waits.push(() => resolve(open(input)));
      });
    server.say(server.world.other, "Two");
    server.say(server.world.me, "Three");
    server.say(server.world.other, "Four");
    await pass();
    // the first frame's message is being opened: nothing after it is taken over it
    expect(phone.shown).toEqual(["One"]);
    for (let turns = 0; turns < 20 && waits.length > 0; turns += 1) {
      waits.shift()?.();
      await pass();
    }
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "Two", "Three", "Four"]]);
    // and it was kept so: started again with nobody to ask, it shows the same
    server.answer = () => Response.error();
    const next = again(phone, server);
    next.chat.start();
    await pass();
    expect(next.shown).toEqual(["One", "Two", "Three", "Four"]);
  });

  test("is read whole: the messages, the log and the key set, with one pass and one socket", async () => {
    const server = serverWith("One", "Two", "Three");
    const phone = phoneOn(server);
    expect([phone.stand, phone.shown]).toEqual(["checking", []]);
    phone.chat.start();
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "Two", "Three"]]);
    expect(phone.chat.view.line(2)).toMatchObject({ seq: 2, mine: true, at: server.world.at(2).at });
    const asked = phone.asked();
    expect(asked.filter((each) => each === "pass" || each === "live")).toEqual(["pass", "live"]);
    expect(asked).toHaveLength(new Set(asked).size);
    await pass(5 * MINUTE);
    expect(phone.asked()).toEqual([]);
  });

  test("shows what this phone kept at once, with nobody to ask, and goes on once there is", async () => {
    const server = serverWith("One", "Two");
    const phone = again(await opened(server), server);
    server.answer = () => Response.error();
    phone.isBackendUp = false;
    phone.chat.start();
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["offline", ["One", "Two"]]);
    server.say(server.world.other, "Three");
    server.answer = undefined;
    phone.isBackendUp = true;
    await pass(MINUTE);
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "Two", "Three"]]);
  });

  test("reads only what is new when it is opened again", async () => {
    const server = serverWith("One", "Two");
    const first = await opened(server);
    first.asked();
    const phone = again(first, server);
    server.say(server.world.other, "Three");
    phone.chat.start();
    await pass();
    expect(phone.shown).toEqual(["One", "Two", "Three"]);
    const asked = phone.asked().filter((each) => each !== "pass" && each !== "live");
    expect(asked).toEqual(["messages?after=2", "keys?limit=1"]);
  });

  test("takes what the socket brings, a new card and its key set before the message under them", async () => {
    const server = serverWith("One");
    const { me, other } = server.world;
    const phone = await opened(server);
    phone.asked();
    server.say(other, "Two");
    other.nextCard();
    server.enter(other);
    server.renew(other);
    server.say(other, "Three");
    server.say(me, "Four");
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "Two", "Three", "Four"]]);
    expect(phone.asked()).toEqual([]);
  });

  test("is told of each change once it is there, and gives another view then alone", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    const seen: (readonly string[])[] = [];
    phone.chat.subscribe(() => seen.push(phone.shown));
    const { view } = phone.chat;
    expect(phone.chat.view).toBe(view);
    server.say(server.world.other, "Two");
    // the frame is taken once its message opened, which the core answers by promise
    await pass();
    expect(phone.chat.view).not.toBe(view);
    expect(seen.at(-1)).toEqual(["One", "Two"]);
  });

  test.for(["messages", "log", "keys", "removals"])("takes the answer to %s though frames overtook it", async (which) => {
    const server = serverWith("One", "Two", "Three");
    server.takeBack(server.world.other, 1);
    const phone = phoneOn(server);
    const held = server.hold(which);
    phone.chat.start();
    await pass();
    server.say(server.world.other, "Four");
    server.takeBack(server.world.other, 3);
    server.say(server.world.me, "Five");
    await pass();
    held.give();
    await pass();
    // a device's first page has the removals of its messages: it asks for them only when more came since
    expect(held.isAsked || which === "removals").toBe(true);
    expect([phone.stand, phone.shown]).toEqual(["whole", ["(removed)", "Two", "(removed)", "Four", "Five"]]);
  });

  test("takes everything once from a socket that gives each frame twice", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    server.isTwice = true;
    const { me, other } = server.world;
    other.nextCard();
    server.enter(other);
    server.renew(me);
    server.say(other, "Two");
    server.say(me, "Three");
    server.takeBack(other, 2);
    server.say(other, "Four");
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "(removed)", "Three", "Four"]]);
  });

  test("reads what it missed when the socket ends in the middle of a page", async () => {
    const server = serverWith("One", "Two", "Three", "Four", "Five");
    server.page = 2;
    const first = await opened(server);
    expect(first.shown).toEqual(["Five"]);
    const phone = again(first, server);
    for (const words of ["Six", "Seven", "Eight", "Nine"]) {
      server.say(server.world.other, words);
    }
    const held = server.hold("messages?after=7");
    phone.chat.start();
    await pass();
    expect(phone.shown).toEqual(["Five", "Six", "Seven"]);
    server.end();
    server.takeBack(server.world.other, 6);
    server.say(server.world.other, "Ten");
    await pass();
    held.give();
    await pass(MINUTE);
    expect([phone.stand, phone.shown]).toEqual(["whole", ["Five", "(removed)", "Seven", "Eight", "Nine", "Ten"]]);
  });

  test("hears of what was taken back while it was closed", async () => {
    const server = serverWith("One", "Two", "Three");
    const phone = again(await opened(server), server);
    server.takeBack(server.world.other, 3);
    server.takeBack(server.world.me, 2);
    phone.chat.start();
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "(removed)", "(removed)"]]);
  });

  test("reads the older messages page by page, up to the first", async () => {
    const server = serverWith("One", "Two", "Three", "Four", "Five", "Six");
    server.page = 3;
    const phone = await opened(server);
    expect([phone.shown, phone.chat.view.hasOlder]).toEqual([["Five", "Six"], true]);
    const reading = phone.chat.older();
    expect(phone.chat.view.isReadingOlder).toBe(true);
    await pass();
    await reading;
    expect(phone.shown).toEqual(["Three", "Four", "Five", "Six"]);
    server.takeBack(server.world.other, 1);
    for (const _ of [1, 2, 3]) {
      void phone.chat.older();
      await pass();
    }
    expect([phone.shown, phone.chat.view.hasOlder]).toEqual([["(removed)", "Two", "Three", "Four", "Five", "Six"], false]);
    phone.asked();
    await phone.chat.older();
    expect(phone.asked()).toEqual([]);
  });

  test("asks for a new pass and opens a new socket before the old one ends, and lets go of the old one after", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    const [first] = server.live;
    phone.asked();
    await pass(8 * MINUTE);
    expect(phone.asked()).toEqual([]);
    const ends: boolean[] = [];
    phone.chat.subscribe(() => ends.push(server.live.length > 0));
    await pass(1.5 * MINUTE);
    expect(phone.asked().filter((each) => each === "pass" || each === "live")).toEqual(["pass", "live"]);
    expect([first?.isOpen, server.live.length, ends.every(Boolean)]).toEqual([false, 1, true]);
    server.say(server.world.other, "Two");
    await pass();
    expect(phone.shown).toEqual(["One", "Two"]);
  });

  test("asks for a new pass at once when a lock-out ended them all", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    phone.asked();
    server.endPasses();
    server.say(server.world.other, "Two");
    await pass(MINUTE);
    expect(phone.shown).toEqual(["One", "Two"]);
    expect(phone.asked().filter((each) => each === "pass")).toHaveLength(1);
  });

  test("asks once more with a new pass where the chat doesn't take the one it has, and no more than that", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    phone.asked();
    server.answer = (what) => (what.startsWith("messages") || what === "live" ? refusal("no_pass") : undefined);
    server.end();
    await pass(1000);
    expect(phone.stand).toBe("offline");
    const asked = phone.asked();
    // two for each look, of which the first second has three or four, by chance
    expect(asked.filter((each) => each.startsWith("messages")).length).toBeLessThanOrEqual(8);
    server.answer = undefined;
    server.say(server.world.other, "Two");
    await pass(MINUTE);
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "Two"]]);
  });

  test("doesn't open the socket again that another one of this device's replaced, until the app comes to the front", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    phone.asked();
    server.end(4002);
    await pass(5 * MINUTE);
    expect(phone.asked()).toEqual([]);
    server.say(server.world.other, "Two");
    phone.presence.goes("away");
    phone.presence.goes("back");
    await pass();
    expect([server.live.length, phone.shown]).toEqual([1, ["One", "Two"]]);
  });

  test("closes its socket in the background and asks nothing there, and reads what came once it is back", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    phone.presence.goes("away");
    expect(server.live).toEqual([]);
    phone.asked();
    server.say(server.world.other, "Two");
    await pass(30 * MINUTE);
    expect([phone.asked(), phone.shown]).toEqual([[], ["One"]]);
    phone.presence.goes("back");
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One", "Two"]]);
  });

  test("asks nothing any more once it is closed, though answers were on their way", async () => {
    const server = serverWith("One");
    const phone = phoneOn(server);
    const held = server.hold("messages");
    phone.chat.start();
    await pass();
    phone.chat.stop();
    held.give();
    phone.asked();
    await pass(30 * MINUTE);
    expect([phone.asked(), server.live, vi.getTimerCount()]).toEqual([[], [], 0]);
  });

  test("pings at least every 30 s, and opens another socket when one brings nothing any more", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    const [socket] = server.live;
    await pass(2 * MINUTE);
    expect(socket?.sent.length).toBeGreaterThanOrEqual(4);
    expect(new Set(socket?.sent)).toEqual(new Set(["ping"]));
    // the network under it is gone, and nobody says so
    if (socket !== undefined) {
      socket.gives = () => undefined;
    }
    server.world.say(server.world.other, "Two");
    await pass(MINUTE);
    expect([server.live.length, phone.shown]).toEqual([1, ["One", "Two"]]);
  });

  test("still reads what is new where no socket opens at all", async () => {
    const server = serverWith("One");
    server.answer = (what) => (what === "live" ? refusal("unavailable") : undefined);
    const phone = await opened(server);
    expect([phone.stand, phone.shown]).toEqual(["whole", ["One"]]);
    server.say(server.world.other, "Two");
    await pass(2 * MINUTE);
    expect(phone.shown).toEqual(["One", "Two"]);
    expect(phone.asked().length).toBeLessThan(40);
  });

  test.for([
    ["paused", "paused"],
    ["card_needed", "card_needed"],
    ["waiting", "waiting"],
  ] as const)("says that the chat stands %s, from the socket and from a page, and that it goes on", async ([state, stand]) => {
    const server = serverWith("One");
    const phone = await opened(server);
    server.stand(state);
    expect(phone.stand).toBe(stand);
    server.stand(null);
    expect(phone.stand).toBe("whole");
    server.stand(state);
    const next = again(phone, server);
    server.answer = (what) => (what === "live" ? refusal("unavailable") : undefined);
    next.chat.start();
    await pass();
    expect([next.stand, next.shown]).toEqual([stand, ["One"]]);
  });

  test("goes by the socket's state and not by that of a page that was read before it", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    server.answer = undefined;
    const held = server.hold("messages");
    server.world.say(server.world.other, "Two");
    server.say(server.world.other, "Three");
    await pass();
    expect(held.isAsked).toBe(true);
    server.stand("paused");
    held.give();
    await pass();
    expect([phone.stand, phone.shown]).toEqual(["paused", ["One", "Two", "Three"]]);
  });

  test("says that a chat was closed, that the other person's account is gone, and that this person may only read", async () => {
    const closed = serverWith("One");
    const one = await opened(closed);
    closed.closes();
    expect(one.stand).toBe("closed");
    const gone = serverWith("One");
    const two = await opened(gone);
    gone.goes();
    expect(two.stand).toBe("gone");
    const read = serverWith("One");
    read.can = "read";
    const three = await opened(read);
    expect([three.stand, three.shown]).toEqual(["read_only", ["One"]]);
  });

  test("says that it waits for the Sylo on the person's own computer, though every pass only reads for as long", async () => {
    const server = serverWith("One");
    server.can = "read";
    server.state = "paused";
    const phone = await opened(server);
    expect([phone.stand, phone.shown]).toEqual(["paused", ["One"]]);
    server.stand(null);
    expect(phone.stand).toBe("read_only");
  });

  test("says whether its messages were read at all, and whether the last ask got an answer, whatever else it stands at", async () => {
    const server = serverWith();
    server.answer = (what) => (what.startsWith("messages") || what === "live" ? Response.error() : undefined);
    const phone = await opened(server);
    expect(phone.chat.view).toMatchObject({ isRead: false, isOffline: true, newest: 0 });
    server.answer = undefined;
    await pass(MINUTE);
    expect(phone.chat.view).toMatchObject({ isRead: true, isOffline: false, newest: 0 });
    server.say(server.world.other, "One");
    server.goes();
    await pass();
    // what is kept was read before
    const next = again(phone, server);
    server.answer = () => Response.error();
    next.chat.start();
    await pass();
    expect(next.chat.view).toMatchObject({ stand: "gone", isRead: true, isOffline: true });
  });

  test("says nobody answers for a state this build doesn't know that Sylo needs an update", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    server.stand("resting" as never);
    expect(phone.stand).toBe("update");
  });

  test("tells the engine that chats are closed where it asks", async () => {
    const server = serverWith("One");
    server.answer = () => refusal("not_available");
    const phone = await opened(server);
    expect(phone.closed).toBeGreaterThan(0);
  });

  test("says once that the other person's set doesn't open here, and nothing of its own person's", async () => {
    const server = serverWith("One");
    const phone = phoneOn(server);
    const [talk] = phone.talks;
    if (talk !== undefined) {
      talk.openKeySet = async () => ({ ok: false, code: "key_mismatch" });
    }
    phone.chat.start();
    await pass();
    expect(phone.shown).toEqual(["(unchecked)"]);
    expect(phone.asked().filter((each) => each === "unopened")).toHaveLength(1);
    server.end();
    await pass(MINUTE);
    expect(phone.asked().filter((each) => each === "unopened")).toHaveLength(0);
    server.renew(server.world.me);
    await pass();
    expect(phone.asked().filter((each) => each === "unopened")).toHaveLength(0);
  });

  test("shows a message once the account's talk keys can be read, and lets them be read by one ask", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    const { me } = server.world;
    me.nextCard();
    server.enter(me);
    server.renew(server.world.other);
    server.say(server.world.other, "Two");
    phone.isBackendUp = false;
    await pass();
    expect([phone.shown, phone.stand]).toEqual([["One", "(later)"], "offline"]);
    phone.isBackendUp = true;
    phone.talks = [...phone.talks, talkOf(core, me)];
    await pass(MINUTE);
    expect([phone.shown, phone.stand]).toEqual([["One", "Two"], "whole"]);
  });

  test("has the other person's pin follow the log past a device they added", async () => {
    const server = serverWith("One");
    const { other } = server.world;
    const phone = await opened(server);
    other.restate();
    other.nextCard();
    server.enter(other);
    server.renew(server.world.me);
    server.say(other, "Two");
    await pass();
    // the log's own statements lead from the pin to the card, so the words are shown; it is what is sealed to them that needs the pin
    expect([phone.shown, phone.stand]).toEqual([["One", "Two"], "whole"]);
    expect(phone.follows.map(({ reach }) => reach)).toEqual([{ rotations: 0, n: 1 }]);
    phone.pins = [other.known()];
    phone.follows[0]?.says("kept");
    await pass();
    expect(phone.chat.held?.lines.pins.at(-1)?.statement?.n).toBe(1);
    // a pin that is there is asked for no more
    server.say(other, "Three");
    await pass(MINUTE);
    expect(phone.follows).toHaveLength(1);
  });

  test("has it follow a lock-out of theirs too, and takes the ask back when the chat is closed", async () => {
    const server = serverWith("One");
    const { other } = server.world;
    const phone = await opened(server);
    other.lockOut();
    server.enter(other);
    server.renew(server.world.me);
    server.say(other, "Two");
    await pass();
    expect(phone.follows.map(({ reach, isStopped }) => [reach, isStopped])).toEqual([[{ rotations: 1, n: 1 }, false]]);
    phone.chat.stop();
    expect(phone.follows[0]?.isStopped).toBe(true);
  });

  test("asks no pin to follow when the chat was closed while it read the lines the log is held against", async () => {
    const server = serverWith("One");
    const { other } = server.world;
    const phone = await opened(server);
    const of = phone.lines.of.bind(phone.lines);
    let give = (): void => undefined;
    const until = new Promise<void>((resolve) => {
      give = resolve;
    });
    vi.spyOn(phone.lines, "of").mockImplementation(async (...asked) => {
      await until;
      return await of(...asked);
    });
    other.lockOut();
    server.enter(other);
    server.renew(server.world.me);
    server.say(other, "Two");
    await pass();
    expect(phone.lines.of).toHaveBeenCalled();
    phone.chat.stop();
    phone.records.splice(0);
    give();
    await pass(30 * MINUTE);
    expect(phone.follows.filter(({ isStopped }) => !isStopped)).toEqual([]);
    expect(phone.records).toEqual([]);
  });

  test("has a contact this device met no pin of yet pinned, and shows the log once it is", async () => {
    const server = serverWith("One");
    // the account's own entries say who the other person is only while the log has its newest lock-out
    const talk = talkOf(core, server.world.me);
    server.world.me.lockOut();
    const phone = phoneOn(server);
    phone.talks = [talk, ...phone.talks];
    const pins = phone.pins;
    phone.pins = [];
    phone.chat.start();
    await pass();
    expect(phone.follows.map(({ reach }) => reach)).toEqual([{ rotations: 0, n: 0 }]);
    expect(phone.shown).toEqual(["(unchecked)"]);
    phone.pins = pins;
    phone.follows[0]?.says("kept");
    await pass();
    expect([phone.shown, phone.stand]).toEqual([["One"], "whole"]);
  });

  test.each([
    ["mismatch", "link_again"],
    ["no_start", "link_again"],
    ["unpinned", "read_only"],
    ["blocked", "read_only"],
  ] as const)("says what is to be done about a contact whose pin doesn't come, and not that it waits (%s)", async (answer, stand) => {
    const server = serverWith("One");
    const { other } = server.world;
    const phone = await opened(server);
    other.lockOut();
    server.enter(other);
    server.stand("waiting");
    server.renew(server.world.me);
    await pass();
    const [follow] = phone.follows;
    let told = 0;
    phone.chat.subscribe(() => {
      told += 1;
    });
    follow?.says(answer);
    expect([phone.stand, told, follow?.isStopped]).toEqual([stand, 1, false]);
    follow?.says("waiting");
    expect([phone.stand, told]).toEqual(["waiting", 2]);
    follow?.says(answer);
    phone.pins = [other.known()];
    follow?.says("kept");
    await pass();
    expect([phone.stand, phone.follows.length]).toEqual(["waiting", 1]);
  });

  test("reads the other person's record where the pin says less than it leads to, at growing gaps", async () => {
    const server = serverWith("One");
    const { other } = server.world;
    other.restate();
    const phone = phoneOn(server);
    // the pin's place without the statements that lead there
    phone.pins = [other.known(1, false)];
    phone.isBackendUp = false;
    phone.chat.start();
    await pass(10 * MINUTE);
    expect(phone.records.length).toBeLessThan(40);
    phone.isBackendUp = true;
    await pass(10 * MINUTE);
    expect([phone.shown, phone.stand]).toEqual([["One"], "whole"]);
    const reads = phone.records.length;
    await pass(60 * MINUTE);
    expect(phone.records).toHaveLength(reads);
  });

  test("says that the two must link again when the other person's record begins another line, and goes on once they did", async () => {
    const server = serverWith("One");
    const { other, me } = server.world;
    const phone = await opened(server);
    const was = other.known();
    other.startOver();
    server.enter(other, { by: me });
    await pass(MINUTE);
    expect([phone.shown, phone.stand]).toEqual([["One"], "link_again"]);
    phone.pins = [was, other.known()];
    await pass(20 * MINUTE);
    server.renew(me);
    server.say(other, "Two");
    await pass();
    expect([phone.shown, phone.stand]).toEqual([["One", "Two"], "whole"]);
    phone.isMismatched = true;
    phone.chat.look();
    expect(phone.stand).toBe("link_again");
  });

  test("shows no word of a chat that was swapped for another one, says so, and asks no more", async () => {
    const server = serverWith("One", "Two");
    const phone = again(await opened(server), server);
    const other = new World(core);
    other.enter(other.me, { other: other.other.line[0]?.id ?? new Uint8Array(32) });
    other.enter(other.other, { by: other.me });
    other.renew();
    const swapped = new ChatServer(core, other);
    for (const words of ["Else", "Two", "Three"]) {
      swapped.say(other.other, words);
    }
    phone.chat.stop();
    const next = phoneOn(swapped, { shelf: phone.shelf });
    next.chat.start();
    await pass();
    expect([next.stand, next.shown]).toEqual(["broken", ["One", "Two"]]);
    next.asked();
    await pass(10 * MINUTE);
    expect(next.asked().filter((each) => each !== "pass" && each !== "live" && !each.startsWith("keys"))).toEqual([]);
  });

  test("asks a server that answers nonsense at growing gaps, and keeps what it has", async () => {
    const server = serverWith("One");
    const phone = await opened(server);
    phone.asked();
    server.answer = (what) =>
      what.startsWith("messages") ? Response.json({ messages: [{ ...rowOf(server), from: b64u(new Uint8Array(32)) }], now: nowOf(server) }) : undefined;
    server.world.say(server.world.other, "Two");
    server.say(server.world.other, "Three");
    await pass(10 * MINUTE);
    expect(phone.asked().filter((each) => each.startsWith("messages")).length).toBeLessThan(25);
    expect([phone.shown, phone.stand]).toEqual([["One"], "offline"]);
    server.answer = undefined;
    await pass(2 * MINUTE);
    expect([phone.shown, phone.stand]).toEqual([["One", "Two", "Three"], "whole"]);
  });

  test("reads the chat anew when a part of it isn't in the store any more", async () => {
    const server = serverWith("One", "Two");
    const phone = again(await opened(server), server);
    await phone.kept.place(server.world.pair.chat).keepMessages(0, []);
    phone.chat.start();
    await pass(MINUTE);
    expect([phone.shown, phone.stand]).toEqual([["One", "Two"], "whole"]);
  });

  test("says how far the person read, with the other person's count there, and nothing where that isn't known", async () => {
    const server = serverWith("One", "Two", "Three", "Four");
    const phone = await opened(server);
    phone.chat.read(4);
    phone.chat.read(2);
    phone.chat.read(99);
    expect(phone.read).toEqual([
      { seq: 4, count: 2 },
      { seq: 2, count: 1 },
      { seq: 4, count: 2 },
    ]);
  });

  test("puts no pass in a header that isn't 32 bytes in base64url", async () => {
    const server = serverWith("One");
    const { chat } = server.world.pair;
    let given = "";
    server.answer = (what) => (what === "pass" ? Response.json({ chat, pass: given, can: "send", until: Date.now() + 600_000 }) : undefined);
    const phone = phoneOn(server);
    for (const said of ["pass\r\nx-other: 1", "", "AAAA", `${"A".repeat(43)}=`]) {
      given = said;
      expect(await phone.passes.get(), said).toEqual({ ok: false, code: "network" });
    }
    phone.chat.start();
    await pass(MINUTE);
    expect(phone.asked().filter((each) => each !== "pass")).toEqual([]);
    expect(phone.stand).toBe("offline");
  });

  test("carries its pass in the chat's own header, and no token or cookie", async () => {
    const server = serverWith("One");
    const seen: (readonly [string, readonly string[]])[] = [];
    const calls = chatCalls(
      {
        edgeOrigin: EDGE,
        fetch: async (url, init) => {
          seen.push([new URL(url).pathname.split("/").at(-1) ?? "", [...new Headers(init.headers).keys()].sort()]);
          expect(init.credentials).toBe("omit");
          return server.fetch(url, init);
        },
      },
      server.world.pair.chat,
    );
    await calls.messages("pass");
    await calls.unopened("pass", 1);
    expect(seen).toEqual([
      ["messages", ["sylo-pass"]],
      ["unopened", ["content-type", "sylo-pass"]],
    ]);
    expect(calls.live("pass")).toEqual({ url: `wss://edge.example.com/chat/${server.world.pair.chat}/live`, headers: { "sylo-pass": "pass" } });
  });
});

function rowOf(server: ChatServer) {
  const { seq, at, run, id, hash, card, count, epoch, log, size } = server.world.at(2);
  return { seq, at, run: b64u(run), id: b64u(id), hash: b64u(hash), card, count, epoch, log, size };
}

function nowOf(server: ChatServer) {
  const { newest, log, removed } = server.world;
  return {
    newest: { seq: newest.seq, run: b64u(newest.run) },
    log: { n: log.n, id: b64u(log.id) },
    ...{ epoch: 1, state: null, gone: false, closed: false, removals: removed },
  };
}
