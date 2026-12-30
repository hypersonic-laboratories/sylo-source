// The account's newest card into every chat of the person's list (the chats spec, rule 18), over the real crypto core and relays that do what the chats spec
// says (./test-server.ts): after a lock-out, with nobody writing, this phone puts the person's own entry with the new card into each chat, hidden ones and a
// removed contact's among them, a few at a time and with the app in front, and only then notes the card as owed no more. A stop half way is taken up again at
// the next start, a chat that lies is asked at growing gaps, and nothing happens while chats are off.
import type { SyloCrypto } from "@sylo/crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatsSource, PhoneChats } from "../device/phone-chats.ts";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { Mismatched } from "../people/mismatched.ts";
import { PinFollows } from "../people/pin-follows.ts";
import { noteCard, noteInChats, owedToChats } from "../people/talk-owed.ts";
import { memoryStore } from "../platform/device-store.ts";
import { type ChatsInput, chatsHere, createChats, type OwnChats } from "./chats.ts";
import type { KeptChats } from "./kept-chats.ts";
import { chainOf, Phone, Presence } from "./test-phone.ts";
import { ChatServer, ChatServers, EDGE, refusal, type TestTalk, talkOf } from "./test-server.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { b64u, made, type Person, World } from "./test-world.ts";

const MINUTE = 60_000;

const store = vi.hoisted(() => ({ open: (): unknown => undefined }));
vi.mock("./chat-shelf.ts", async (actual) => ({ ...(await actual<typeof import("./chat-shelf.ts")>()), openKeptChats: () => store.open() }));

/** The person's phone with chats with several contacts, over one store of chats and one store of its own notes, which outlive the app. */
class Handset {
  readonly shelf = new MemoryShelf();
  readonly notes = memoryStore();
  readonly presence = new Presence();
  readonly mismatched = new Mismatched();
  readonly servers: ChatServers;
  readonly me: Person;
  readonly #core: SyloCrypto;
  /** The cards the person had so far, each with the secrets its record holds. */
  readonly talks: { readonly card: Uint8Array; readonly talk: TestTalk }[] = [];
  /** The card the account's record serves; the newest unless a test holds an older one back. */
  served: Uint8Array;
  phone: PhoneChats;
  kept: KeptChats | undefined;
  /** How often the note of the card owed was read, and written as in every chat. */
  owedReads = 0;
  notesWritten = 0;
  /** How many reads, and writes, of the note fail next. */
  readsFail = 0;
  writesFail = 0;
  readonly #looked = new Set<() => void>();
  #made = 0;

  constructor(core: SyloCrypto, servers: ChatServers) {
    this.#core = core;
    this.servers = servers;
    this.me = (servers.chats[0] as ChatServer).world.me;
    this.talks.push({ card: this.me.card.bytes, talk: talkOf(core, this.me) });
    this.served = this.me.card.bytes;
    this.phone = this.device();
    store.open = () => {
      this.kept?.close();
      this.kept = storeOn(this.shelf);
      return this.kept;
    };
  }

  get account(): string {
    return b64u(this.me.account);
  }

  device(): PhoneChats {
    this.#made += 1;
    return {
      ...chainOf(this.me),
      id: made(`device ${this.#made}`, 16),
      core: this.#core,
      livesAtHome: () => false,
      // the own chain bears out each card of the identity it has now
      checkOwnCard: (card) => this.talks.find((each) => b64u(each.card) === b64u(card) && each.talk.keys.rotations === this.me.rotations)?.talk.keys,
      sealChats: async (_name, _slot, plaintext) => plaintext,
      openChats: async (_name, _slot, envelope) => envelope,
      openTalk: async ({ id }) => {
        const held = this.talks[Number(id.slice("talk-".length))];
        return held === undefined ? undefined : { ...held.talk, drop: () => undefined };
      },
      requestProof: async () => new Uint8Array(3),
    };
  }

  /** What a look at the account's talk keys did on this phone: the card it came to is noted, and the chats are told the look ended. */
  async looked(): Promise<void> {
    await noteCard(this.notes, this.account, { rotations: this.me.card.rotations, n: this.me.card.n });
    for (const listener of [...this.#looked]) {
      listener();
    }
  }

  /** The person locks another device out on this phone: another device, the next card served and noted, and every chat told, so each waits for it. */
  async lockOut(): Promise<void> {
    this.me.lockOut();
    this.talks.push({ card: this.me.card.bytes, talk: talkOf(this.#core, this.me) });
    this.served = this.me.card.bytes;
    this.phone = this.device();
    for (const chat of this.servers.chats) {
      chat.endPasses();
      chat.waitsForCard(this.me);
    }
    await this.looked();
  }

  /** The next card under the same identity, served and noted on this phone, with no lock-out: the device stays the one it was. */
  async nextCard(): Promise<void> {
    this.me.nextCard();
    this.talks.push({ card: this.me.card.bytes, talk: talkOf(this.#core, this.me) });
    this.served = this.me.card.bytes;
    await this.looked();
  }

  /** The talk secrets of the newest card, which sign its entries. */
  get newest(): TestTalk {
    return (this.talks.at(-1) as { readonly talk: TestTalk }).talk;
  }

  get source(): ChatsSource {
    const { me, servers } = this;
    const person = (account: Uint8Array): Person => (b64u(account) === b64u(me.account) ? me : servers.with(account).world.other);
    return {
      phone: async () => this.phone,
      signer: async () => this.phone,
      talkRecords: async () => this.talks.map((_, at) => ({ id: `talk-${at}`, version: 1, envelope: new Uint8Array() })),
      line: async (account) => person(account).line.map(({ bytes }) => bytes),
      pins: async (_me, contact) => [servers.with(contact).world.other.known()],
      talkCard: async (account) => (b64u(account) === b64u(me.account) ? this.served : person(account).card.bytes),
      contactCard: async (_me, contact) => ({ card: servers.with(contact).world.other.card.bytes, conflict: false }),
      livesAtHome: async () => false,
      cardOwed: async (account) => {
        this.owedReads += 1;
        if (this.readsFail > 0) {
          this.readsFail -= 1;
          throw new Error("the store doesn't open");
        }
        return await owedToChats(this.notes, b64u(account));
      },
      cardInChats: async (account, number) => {
        this.notesWritten += 1;
        if (this.notesWritten > 200) {
          // a walk that notes over and over fails its test here rather than spinning for ever
          return await new Promise<void>(() => undefined);
        }
        if (this.writesFail > 0) {
          this.writesFail -= 1;
          throw new Error("the store doesn't take it");
        }
        await noteInChats(this.notes, b64u(account), number);
      },
      cardLooked: (listener) => {
        this.#looked.add(listener);
        return () => this.#looked.delete(listener);
      },
      edgeOrigin: EDGE,
    };
  }

  get rest(): Omit<ChatsInput, keyof ChatsSource> {
    const { servers, presence, mismatched } = this;
    return { fetch: servers.fetch, open: servers.open, presence, follow: new PinFollows().follow, mismatched };
  }
}

describe.skipIf(noPhoneCore)("the account's newest card, into every chat of the list", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const ends: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 25, 12, 0, 0));
  });
  afterEach(() => {
    for (const end of ends.splice(0)) {
      end();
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

  /** The person's chats with contacts by these names, each opened by both and with a key set; one person, Ana, on this phone. */
  const handsetWith = async (...names: readonly string[]): Promise<Handset> => {
    const [first] = names;
    const ana = World.open(core, undefined, first).me;
    const servers = new ChatServers(names.map((name) => new ChatServer(core, World.open(core, ana, name))));
    const handset = new Handset(core, servers);
    // the card the person has now is in every chat already
    await handset.looked();
    await noteInChats(handset.notes, handset.account, { rotations: 0, n: 1 });
    return handset;
  };
  const started = async (handset: Handset): Promise<OwnChats & { end: () => void }> => {
    const chats = createChats({ ...handset.source, ...handset.rest });
    const end = chats.start();
    ends.push(end);
    await pass();
    return Object.assign(chats, { end });
  };
  /** Each chat's own entries of the person's, by the card each carries: what its log holds of them. */
  const ownCards = (server: ChatServer): readonly string[] =>
    server.world.entries.flatMap((entry) => {
      const read = core.decodeObject("chat-card", entry);
      if (!read.ok || read.object.step !== "own" || !(read.object.card instanceof Uint8Array)) {
        return [];
      }
      const card = core.decodeObject("talk-card", read.object.card);
      const isMine = b64u(read.object.of as Uint8Array) === b64u(server.world.me.account);
      return card.ok && isMine ? [`${Number(card.object.rotations)}.${Number(card.object.n)}`] : [];
    });
  /** The id of the line statement a chat's newest entry begins with, where it carries a number 0: a line that began, or began again, there. */
  const firstOfLine = (server: ChatServer): string | undefined => {
    const read = core.decodeObject("chat-card", server.world.entries.at(-1) as Uint8Array);
    const [first] = read.ok ? (read.object.line as readonly Uint8Array[]) : [];
    const said = first === undefined ? undefined : core.decodeObject("peer-line", first);
    return said?.ok === true && Number(said.object.n) === 0 ? b64u(said.id) : undefined;
  };
  /** How many runs of entries this phone posted to a chat. */
  const entered = (server: ChatServer): number => server.posted.filter(({ route }) => route === "log").length;
  const owed = (handset: Handset) => owedToChats(handset.notes, handset.account);

  test("after a lock-out with nobody writing, each chat gets the person's own entry with the new card, a hidden one too, and takes messages again", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di", "Eve");
    const [ben, cy, , eve] = handset.servers.chats as [ChatServer, ChatServer, ChatServer, ChatServer];
    ben.say(ben.world.other, "Hi");
    cy.say(cy.world.other, "Hello");
    cy.changes({ hidden: true });
    eve.say(eve.world.other, "Bye");
    // Eve was removed as a contact: the chat stays in the list, hidden, and only reads
    eve.can = "read";
    eve.changes({ hidden: true });
    const chats = await started(handset);
    expect(await owed(handset)).toBeUndefined();
    expect(handset.servers.chats.map(entered)).toEqual([0, 0, 0, 0]);

    await handset.lockOut();
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    expect(handset.servers.chats.map(({ state }) => state)).toEqual(["card_needed", "card_needed", "card_needed", "card_needed"]);
    await pass(2 * MINUTE);
    // one run of entries each, with the new card after the old one, signed by the new card's keys alone
    expect(handset.servers.chats.map(entered)).toEqual([1, 1, 1, 1]);
    expect(handset.servers.chats.map(ownCards)).toEqual([
      ["0.1", "1.1"],
      ["0.1", "1.1"],
      ["0.1", "1.1"],
      ["0.1", "1.1"],
    ]);
    expect(handset.newest.made).toEqual(["own entry", "own entry", "own entry", "own entry"]);
    expect((handset.talks[0] as { readonly talk: TestTalk }).talk.made).toEqual([]);
    // the cut of each is where the person's messages under the old card end: they wrote none, and nobody else's message is cut off
    const cuts = handset.servers.chats.map((server) => {
      const read = core.decodeObject("chat-card", server.world.entries.at(-1) as Uint8Array);
      return read.ok ? Number((read.object.cut as { readonly seq: number }).seq) : -1;
    });
    expect(cuts).toEqual([0, 0, 0, 0]);
    // every chat took it, so none waits any more, and the card is owed no more
    expect(handset.servers.chats.map(({ state }) => state)).toEqual([null, null, null, null]);
    expect(await owed(handset)).toBeUndefined();
    expect(handset.servers.live("chat")).toBe(0);

    // the chat takes messages again: what the person writes goes, under a new set sealed to the new card
    const chat = chats.open(b64u(ben.world.other.account));
    chat?.send("Back now");
    await pass(MINUTE);
    expect(ben.world.rows.map(({ card }) => `${card.rotations}.${card.n}`)).toEqual(["0.1", "1.1"]);
    expect(handset.newest.made).toContain("message");
    chat?.close();
  });

  test("holds at most three chats open at once, and none once it is done", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di", "Eve", "Fay");
    await started(handset);
    await handset.lockOut();
    await pass(3 * MINUTE);
    expect(handset.servers.chats.map(entered)).toEqual([1, 1, 1, 1, 1]);
    expect(handset.servers.most).toBe(3);
    expect(handset.servers.live("chat")).toBe(0);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a stop half way is taken up again at the next start: what was put in isn't put in again, and the card stays owed until every chat has it", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di");
    const [ben, cy, di] = handset.servers.chats as [ChatServer, ChatServer, ChatServer];
    // nobody answers for two of the chats
    for (const server of [cy, di]) {
      server.answer = (what) => (what === "live" ? undefined : refusal("unavailable"));
    }
    const first = await started(handset);
    await handset.lockOut();
    await pass(5 * MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([1, 0, 0]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    first.end();
    await pass(MINUTE);
    expect(handset.servers.live("chat")).toBe(0);

    // the app starts again over the same store and the same note
    for (const server of [cy, di]) {
      server.answer = undefined;
    }
    await started(handset);
    await pass(2 * MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([1, 1, 1]);
    expect(handset.servers.chats.map(ownCards)).toEqual([
      ["0.1", "1.1"],
      ["0.1", "1.1"],
      ["0.1", "1.1"],
    ]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("chats that nobody answers for are let go of after a while, so they hold up none of the others", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di", "Eve");
    const [ben, cy, di, eve] = handset.servers.chats as [ChatServer, ChatServer, ChatServer, ChatServer];
    // the list is read, and nothing else of those three chats answers
    for (const server of [ben, cy, di]) {
      server.answer = (what) => (what === "live" || what.startsWith("list") ? undefined : refusal("unavailable"));
    }
    await started(handset);
    await handset.lockOut();
    await pass(MINUTE);
    expect(entered(eve)).toBe(0);
    await pass(3 * MINUTE);
    expect([entered(ben), entered(cy), entered(di), entered(eve)]).toEqual([0, 0, 0, 1]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
  });

  test("a chat the other side brought the new card into still gets the person's own entry with it", async () => {
    const handset = await handsetWith("Ben");
    const [ben] = handset.servers.chats as [ChatServer];
    await started(handset);
    // the lock-out, and the other side's device brings the new card before this phone looks at its list
    handset.me.lockOut();
    handset.talks.push({ card: handset.me.card.bytes, talk: talkOf(core, handset.me) });
    handset.served = handset.me.card.bytes;
    handset.phone = handset.device();
    ben.endPasses();
    ben.enter(handset.me, { by: ben.world.other });
    await handset.looked();
    await pass(2 * MINUTE);
    expect(entered(ben)).toBe(1);
    expect(ownCards(ben)).toEqual(["0.1", "1.1"]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a chat that says it took the entry and never shows it is asked at growing gaps, not with every change, and the card stays owed", async () => {
    const handset = await handsetWith("Ben", "Cy");
    const [ben, cy] = handset.servers.chats as [ChatServer, ChatServer];
    ben.dropsEntries = true;
    // past 200 in a row it says no, so that a phone that asks with every change fails here rather than spinning for ever
    ben.answer = (what) => (what === "log" && entered(ben) >= 200 ? refusal("unavailable") : undefined);
    await started(handset);
    await handset.lockOut();
    await pass(10 * MINUTE);
    expect(entered(cy)).toBe(1);
    const first = entered(ben);
    // a few at once, then each after a longer gap; the chat is let go of and opened again in rounds that are further apart each time
    expect(first).toBeGreaterThan(3);
    // about 45 in each span, by the jittered gaps; with no gap at all it is past the relay's 200 within a minute
    expect(first).toBeLessThan(80);
    await pass(30 * MINUTE);
    expect(entered(ben) - first).toBeLessThan(80);
    expect(vi.getTimerCount()).toBeLessThan(20);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
  });

  test("a chat whose contact is gone takes nothing and is let go of; one that needs a new link holds the card owed, is looked at seldom, and gets it once it can", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di");
    const [ben, cy, di] = handset.servers.chats as [ChatServer, ChatServer, ChatServer];
    ben.goes();
    handset.mismatched.set(new Set([b64u(cy.world.other.account)]));
    await started(handset);
    await handset.lockOut();
    const passes = cy.asked.length;
    await pass(10 * MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([0, 0, 1]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    // a round at growing gaps, up to ten minutes, for the one chat that couldn't take it
    expect(cy.asked.filter((what) => what === "pass").length - passes).toBeLessThan(8);

    handset.mismatched.set(new Set());
    await pass(11 * MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([0, 1, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("the card stays owed while the list can't be read, since which chats there are is known only once it is", async () => {
    const handset = await handsetWith("Ben", "Cy");
    const [ben] = handset.servers.chats as [ChatServer, ChatServer];
    ben.answer = (what) => (what.startsWith("list") ? refusal("unavailable") : undefined);
    await started(handset);
    await handset.lockOut();
    await pass(5 * MINUTE);
    expect(handset.servers.chats.map(entered)).toEqual([0, 0]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    ben.answer = undefined;
    await pass(2 * MINUTE);
    expect(handset.servers.chats.map(entered)).toEqual([1, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("goes under no card older than the one noted: while the record still serves the one before, nothing is put in", async () => {
    const handset = await handsetWith("Ben");
    const [ben] = handset.servers.chats as [ChatServer];
    await started(handset);
    // the next card under the same identity, noted on this phone, which the record doesn't serve yet
    const before = handset.served;
    handset.me.nextCard();
    handset.talks.push({ card: handset.me.card.bytes, talk: talkOf(core, handset.me) });
    handset.served = before;
    await handset.looked();
    await pass(5 * MINUTE);
    expect(entered(ben)).toBe(0);
    expect(await owed(handset)).toEqual({ rotations: 0, n: 2 });
    handset.served = handset.me.card.bytes;
    await pass(2 * MINUTE);
    expect(ownCards(ben)).toEqual(["0.1", "0.2"]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("puts nothing in while the app is in the background, and goes on once it is in front", async () => {
    const handset = await handsetWith("Ben", "Cy");
    await started(handset);
    handset.presence.goes("away");
    await handset.lockOut();
    const askedOf = (): readonly number[] => handset.servers.chats.map((chat) => chat.asked.length);
    const before = askedOf();
    await pass(10 * MINUTE);
    expect(askedOf()).toEqual(before);
    expect(handset.servers.chats.map(entered)).toEqual([0, 0]);
    handset.presence.goes("back");
    await pass(2 * MINUTE);
    expect(handset.servers.chats.map(entered)).toEqual([1, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a round that waits isn't put off by a chat on a screen that changes all the time", async () => {
    const handset = await handsetWith("Ben", "Cy");
    const [ben, cy] = handset.servers.chats as [ChatServer, ChatServer];
    // Cy's log can't be read: the chat is held, let go of after two minutes, and opened again in each round
    cy.answer = (what) => (what.startsWith("log") ? refusal("unavailable") : undefined);
    const chats = await started(handset);
    const screen = chats.open(b64u(ben.world.other.account));
    await handset.lockOut();
    // Ben writes every 30 seconds for 12 minutes, and each message changes the chat on the screen
    for (let at = 0; at < 24; at += 1) {
      await pass(30_000);
      ben.say(ben.world.other, `Still there? ${at}`);
    }
    expect(entered(ben)).toBe(1);
    // rounds 2 minutes and a growing gap apart, up to 10 minutes: 10 s, 30 s, 1 minute, 2 minutes. The changes put none of them off
    expect(cy.sockets.length).toBeGreaterThanOrEqual(4);
    expect(cy.sockets.length).toBeLessThanOrEqual(6);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    screen?.close();
  });

  test("puts nothing in while the app is hidden, within the grace too, and goes on once it is in front, with nothing let go of", async () => {
    const handset = await handsetWith("Ben", "Cy");
    await started(handset);
    handset.presence.goes("hidden");
    // a new card with the device as it was, so nothing but the walk can begin
    const reads = handset.owedReads;
    await handset.nextCard();
    const askedOf = (): readonly number[] => handset.servers.chats.map((chat) => chat.asked.length);
    const before = askedOf();
    await pass(MINUTE);
    expect([askedOf(), handset.servers.chats.map(entered), handset.owedReads - reads]).toEqual([before, [0, 0], 0]);
    handset.presence.goes("front");
    await pass(2 * MINUTE);
    expect(handset.servers.chats.map(entered)).toEqual([1, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a round that came due while the app was hidden runs once it is in front", async () => {
    const handset = await handsetWith("Ben", "Cy");
    const [, cy] = handset.servers.chats as [ChatServer, ChatServer];
    cy.answer = (what) => (what.startsWith("log") ? refusal("unavailable") : undefined);
    await started(handset);
    await handset.lockOut();
    // held for two minutes, then the next round is 5 to 10 seconds away: the app is hidden past it
    await pass(2 * MINUTE + 1000);
    expect(cy.sockets.length).toBe(1);
    handset.presence.goes("hidden");
    await pass(MINUTE);
    expect(cy.sockets.length).toBe(1);
    cy.answer = undefined;
    handset.presence.goes("front");
    // at once, not at the next gap
    await pass(2000);
    expect([cy.sockets.length, entered(cy)]).toEqual([2, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a start after a stop half way opens neither the chats that have the card nor one that waits for a new link", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di");
    const [ben, cy, di] = handset.servers.chats as [ChatServer, ChatServer, ChatServer];
    handset.mismatched.set(new Set([b64u(cy.world.other.account)]));
    di.answer = (what) => (what === "live" ? undefined : refusal("unavailable"));
    const first = await started(handset);
    await handset.lockOut();
    await pass(MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([1, 0, 0]);
    first.end();
    di.answer = undefined;
    const passes = (server: ChatServer): number => server.asked.filter((what) => what === "pass").length;
    const [benPasses, cyPasses] = [passes(ben), passes(cy)];
    await started(handset);
    await pass(2 * MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([1, 0, 1]);
    expect([passes(ben) - benPasses, passes(cy) - cyPasses]).toEqual([0, 0]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    // the two link again: the chat waited for that, and takes the card
    handset.mismatched.set(new Set());
    await pass(2 * MINUTE);
    expect([entered(ben), entered(cy), entered(di)]).toEqual([1, 1, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a note that can't be read is read again at growing gaps, and the walk goes on once it is", async () => {
    const handset = await handsetWith("Ben");
    const [ben] = handset.servers.chats as [ChatServer];
    await started(handset);
    handset.readsFail = 3;
    const reads = handset.owedReads;
    await handset.lockOut();
    await pass(5000);
    expect(entered(ben)).toBe(0);
    // 5 to 10 s, 15 to 30 s, 30 to 60 s: the fourth read is past a minute and a half at most
    await pass(2 * MINUTE);
    expect(entered(ben)).toBe(1);
    expect(handset.owedReads - reads).toBeLessThan(8);
    expect(await owed(handset)).toBeUndefined();
  });

  test("a note that isn't written is written again in the next round, not with the next change, and nothing is put in twice", async () => {
    const handset = await handsetWith("Ben", "Cy");
    const [ben] = handset.servers.chats as [ChatServer, ChatServer];
    await started(handset);
    handset.writesFail = 1;
    await handset.lockOut();
    await pass(2000);
    expect([handset.servers.chats.map(entered), handset.notesWritten]).toEqual([[1, 1], 1]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
    // what changes meanwhile writes nothing
    ben.say(ben.world.other, "Hi");
    await pass(1000);
    expect(handset.notesWritten).toBe(1);
    await pass(MINUTE);
    expect([handset.servers.chats.map(entered), handset.notesWritten]).toEqual([[1, 1], 2]);
    expect(await owed(handset)).toBeUndefined();
  });

  test.each([
    ["puts the entry in", false],
    ["puts none in where the two have to link again", true],
  ])("a chat open on a screen while the card is owed %s", async (_, isMismatched) => {
    const server = new ChatServer(core);
    server.say(server.world.other, "Hi");
    const phone = new Phone(core, server);
    phone.chat.start();
    ends.push(() => phone.chat.stop());
    await pass();
    const { me } = server.world;
    me.lockOut();
    const next = talkOf(core, me);
    phone.talks = [...phone.talks, next];
    phone.ownCard = { card: me.card.bytes, keys: next.keys };
    phone.isMismatched = isMismatched;
    phone.cardOwed = { rotations: 1, n: 1 };
    phone.chat.look();
    phone.chat.lookForCard();
    await pass(5 * MINUTE);
    expect([phone.stand === "link_again", entered(server), next.made]).toEqual([isMismatched, isMismatched ? 0 : 1, isMismatched ? [] : ["own entry"]]);
  });

  test("when the account asked for too many passes the whole walk waits as long as it was told, then goes on", async () => {
    const handset = await handsetWith("Ben", "Cy", "Di", "Eve", "Fay");
    const [, cy, , , fay] = handset.servers.chats as [ChatServer, ChatServer, ChatServer, ChatServer, ChatServer];
    let isRefused = false;
    cy.answer = (what) => {
      if (what !== "pass" || isRefused) {
        return undefined;
      }
      isRefused = true;
      return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "retry-after": "60" } });
    };
    await started(handset);
    const passes = (): number => handset.servers.chats.reduce((count, chat) => count + chat.asked.filter((what) => what === "pass").length, 0);
    await handset.lockOut();
    await pass(1000);
    const asked = passes();
    await pass(50_000);
    // nothing asked for a pass in the wait, though the walk had chats to open
    expect([passes() - asked, entered(fay)]).toEqual([0, 0]);
    await pass(2 * MINUTE);
    expect(handset.servers.chats.map(entered)).toEqual([1, 1, 1, 1, 1]);
    expect(await owed(handset)).toBeUndefined();
  });

  // Where the backend held no line, the person's line starts over before the next card is made (crypto objects spec, rule 357; the chats spec, rule 18). A
  // device that looks in that moment, the home computer say, notes the card that stands, the one from before, as owed. Each chat puts in the card the
  // record serves, never one by the note: a chat that has it gets nothing, one that doesn't takes it with the new line, and the next card goes in after.
  test("between a line started over and its next card, the card from before goes only into a chat that hasn't got it, and the next card into every chat", async () => {
    const handset = await handsetWith("Ben", "Cy");
    const [ben, cy] = handset.servers.chats as [ChatServer, ChatServer];
    // the card from before, which a phone put into Ben's chat and not yet into Cy's
    handset.me.nextCard();
    handset.talks.push({ card: handset.me.card.bytes, talk: talkOf(core, handset.me) });
    handset.served = handset.me.card.bytes;
    ben.enter(handset.me);
    // the new statement 0, and this device's look in the moment before the next card: the card that stands is noted owed
    handset.me.lineOver();
    await handset.looked();
    expect(await owed(handset)).toEqual({ rotations: 0, n: 2 });
    await started(handset);
    await pass(2 * MINUTE);
    expect([entered(ben), entered(cy)]).toEqual([0, 1]);
    expect([ownCards(ben), ownCards(cy)]).toEqual([
      ["0.1", "0.2"],
      ["0.1", "0.2"],
    ]);
    expect(firstOfLine(cy)).toBe(b64u(handset.me.line[0]?.id ?? new Uint8Array()));
    expect([ben.state, cy.state, await owed(handset)]).toEqual([null, null, undefined]);

    // the phone that started the line over makes the next card: into both chats, Ben's with the new line from its statement 0, Cy's with none left to tell
    await handset.nextCard();
    await pass(2 * MINUTE);
    expect([entered(ben), entered(cy)]).toEqual([1, 2]);
    expect([ownCards(ben), ownCards(cy)]).toEqual([
      ["0.1", "0.2", "0.3"],
      ["0.1", "0.2", "0.3"],
    ]);
    expect([firstOfLine(ben), firstOfLine(cy)]).toEqual([b64u(handset.me.line[0]?.id ?? new Uint8Array()), undefined]);
    expect([ben.state, cy.state, await owed(handset)]).toEqual([null, null, undefined]);
  });

  test("with chats off nothing is read of the note and nothing is asked, whatever is owed", async () => {
    const handset = await handsetWith("Ben");
    await handset.lockOut();
    const source = vi.fn(() => handset.source);
    const chats = chatsHere({ ...handset.rest, enabled: false, desktop: false, place: "phone", source });
    await pass(5 * MINUTE);
    expect([chats, source.mock.calls.length, handset.owedReads, handset.servers.chats.map(entered)]).toEqual([undefined, 0, 0, [0]]);
    expect(await owed(handset)).toEqual({ rotations: 1, n: 1 });
  });
});
