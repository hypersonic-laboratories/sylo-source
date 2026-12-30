// The person's chats as the screens have them (./face.ts), over the real crypto core and a relay that does what the chats spec says (./test-server.ts): the
// list with its last lines, one chat however many screens show it, what is shown with nobody to ask, and everything that ends: the store, the device, the run.
import type { SyloCrypto } from "@sylo/crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatsSource, PhoneChats } from "../device/phone-chats.ts";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import type { AlertCandidate } from "../notifications/alert-keys.ts";
import { Mismatched } from "../people/mismatched.ts";
import { PinFollows } from "../people/pin-follows.ts";
import { ChatsShut } from "./chat-shelf.ts";
import { type ChatsInput, chatsHere, createChats, type OwnChats } from "./chats.ts";
import type { ChatRow, OneChat } from "./face.ts";
import type { KeptChats } from "./kept-chats.ts";
import { chainOf, Presence } from "./test-phone.ts";
import { ChatServer, EDGE, refusal, talkOf } from "./test-server.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { b64u, made } from "./test-world.ts";

const MINUTE = 60_000;

const store = vi.hoisted(() => ({ open: (): unknown => undefined }));
vi.mock("./chat-shelf.ts", async (actual) => ({ ...(await actual<typeof import("./chat-shelf.ts")>()), openKeptChats: async () => store.open() }));

/** The person's phone, whose app starts, ends and starts again over one store. */
class Handset {
  readonly shelf = new MemoryShelf();
  readonly presence = new Presence();
  readonly mismatched = new Mismatched();
  readonly server: ChatServer;
  readonly #core: SyloCrypto;
  /** This device as it is now, and what signs for the account; a lock-out made here puts another in its place. */
  phone: PhoneChats | "none" | undefined;
  signs: PhoneChats | undefined;
  /** What opening the store comes to. */
  opens: "open" | "shut" | "none" = "open";
  kept: KeptChats | undefined;
  isAtHome: boolean = false;
  /** The secrets of the cards the person had so far, by their records in the vault. */
  readonly talks: ReturnType<typeof talkOf>[] = [];
  secretsDropped = 0;
  asked = 0;
  /** How often the card held of the contact was read. */
  cardsRead = 0;
  /** The device can't open its chain to say where the Sylo lives. */
  whereUnknown: boolean = false;
  /** The accounts whose record serves a talk card. */
  readonly served = new Set<string>();
  /** The contacts as this device holds them for the alert keys, and whom the person blocked; undefined while they can't be read, absent where the build opens no alerts. */
  alertPeople: (() => { readonly candidates: readonly AlertCandidate[]; readonly blocked: ReadonlySet<string> } | undefined) | "absent" = "absent";
  #made = 0;

  constructor(core: SyloCrypto, server: ChatServer) {
    this.#core = core;
    this.server = server;
    this.talks.push(talkOf(core, server.world.me));
    this.served.add(b64u(server.world.me.account)).add(b64u(server.world.other.account));
    this.phone = this.device();
    this.signs = this.phone;
    store.open = () => {
      this.kept?.close();
      if (this.opens === "shut") {
        throw new ChatsShut();
      }
      this.kept = this.opens === "none" ? undefined : storeOn(this.shelf);
      return this.kept;
    };
  }

  device(): PhoneChats {
    const { me } = this.server.world;
    this.#made += 1;
    return {
      ...chainOf(me),
      id: made(`device ${this.#made}`, 16),
      core: this.#core,
      livesAtHome: () => this.isAtHome,
      checkOwnCard: (card) =>
        this.talks.find(
          (each) => b64u(card) === b64u(this.server.world.me.card.bytes) && each.keys.rotations === me.card.rotations && each.keys.n === me.card.n,
        )?.keys,
      sealChats: async (_name, _slot, plaintext) => plaintext,
      openChats: async (_name, _slot, envelope) => envelope,
      openTalk: async ({ id }) => {
        const talk = this.talks.find((_, at) => id === `talk-${at}`);
        const drop = (): void => {
          this.secretsDropped += 1;
        };
        return talk === undefined ? undefined : { ...talk, drop };
      },
      requestProof: async () => new Uint8Array(3),
    };
  }

  /** The person locks another device out on this phone: it has another device and another card from here on. */
  lockOut(): void {
    const { world } = this.server;
    world.me.lockOut();
    this.talks.push(talkOf(this.#core, world.me));
    this.phone = this.device();
    this.signs = this.phone;
    this.server.endPasses();
    this.server.enter(world.me);
    this.server.renew(world.other);
  }

  get source(): ChatsSource {
    const { me, other } = this.server.world;
    return {
      phone: async () => {
        this.asked += 1;
        return this.phone;
      },
      signer: async () => this.signs,
      talkRecords: async () => this.talks.map((_, at) => ({ id: `talk-${at}`, version: 1, envelope: new Uint8Array() })),
      line: async (account) => (b64u(account) === b64u(me.account) ? me : other).line.map(({ bytes }) => bytes),
      pins: async () => [other.known()],
      talkCard: async (account) => {
        const person = b64u(account) === b64u(me.account) ? me : other;
        return this.served.has(b64u(account)) ? person.card.bytes : "none";
      },
      contactCard: async () => {
        this.cardsRead += 1;
        return this.served.has(b64u(other.account)) ? { card: other.card.bytes, conflict: false } : { conflict: false };
      },
      livesAtHome: async () => (this.whereUnknown ? undefined : this.isAtHome),
      cardOwed: async () => undefined,
      cardInChats: async () => undefined,
      cardLooked: () => () => undefined,
      ...(this.alertPeople === "absent" ? {} : { alertPeople: async () => (this.alertPeople === "absent" ? undefined : this.alertPeople()) }),
      edgeOrigin: EDGE,
    };
  }

  get rest(): Omit<ChatsInput, keyof ChatsSource> {
    const { server, presence, mismatched } = this;
    return { fetch: server.fetch, open: server.open, presence, follow: new PinFollows().follow, mismatched };
  }
}

/** The rows in short: the words, or what stands there. */
const short = (rows: readonly ChatRow[] | undefined): readonly string[] => (rows ?? []).map((row) => (row.is === "words" ? row.words : `(${row.is})`));

describe.skipIf(noPhoneCore)("the chats on this phone", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const ends: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const end of ends.splice(0)) {
      end();
    }
    vi.useRealTimers();
  });

  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  /** Sam's chat with the person, Sam's word first and one after another. */
  const handsetWith = (...said: readonly string[]): Handset => {
    const server = new ChatServer(core);
    for (const [at, words] of said.entries()) {
      server.say(at % 2 === 0 ? server.world.other : server.world.me, words);
    }
    return new Handset(core, server);
  };
  const samOf = ({ server }: Handset): string => b64u(server.world.pair.other);
  const started = async (handset: Handset): Promise<OwnChats & { end: () => void }> => {
    const chats = createChats({ ...handset.source, ...handset.rest });
    const end = chats.start();
    ends.push(end);
    await pass();
    return Object.assign(chats, { end });
  };
  const shown = async (chats: OwnChats, handset: Handset): Promise<OneChat> => {
    const chat = chats.open(samOf(handset));
    if (chat === undefined) {
      throw new Error("no chat");
    }
    await pass();
    return chat;
  };
  const live = ({ server }: Handset, kind: "chat" | "list"): number => server.live.filter((each) => each.kind === kind).length;

  describe("the list", () => {
    test("says who wrote the newest message and when, and its words once this phone read them", async () => {
      const handset = handsetWith("Friday?", "Yes", "Great");
      const chats = await started(handset);
      const sam = samOf(handset);
      const { at } = handset.server.world.at(3);
      expect(chats.view).toMatchObject({ stand: "open", isRead: true, hidden: [], unread: 2, unsent: 0 });
      expect(chats.view.shown).toEqual([{ account: sam, last: { as: "unread_here", mine: false }, at, unread: 2, muted: false }]);
      const chat = await shown(chats, handset);
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: false, words: "Great" });
      chat.close();
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: false, words: "Great" });
      // one more while nobody shows the chat
      chats.watch();
      await pass();
      handset.server.say(handset.server.world.me, "At eight");
      await pass();
      expect(chats.view.shown[0]).toMatchObject({ last: { as: "unread_here", mine: true }, unread: 2 });
    });

    test("is there with its last lines at the next start before anybody answers", async () => {
      const handset = handsetWith("Friday?", "Yes");
      const first = await started(handset);
      (await shown(first, handset)).close();
      first.end();
      handset.server.answer = () => Response.error();
      const chats = await started(handset);
      expect(chats.view).toMatchObject({ stand: "open", isRead: false, unread: 1 });
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: true, words: "Yes" });
    });

    test("keeps up with what is taken back, and with a chat that is ahead of it", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      await shown(chats, handset);
      const { server } = handset;
      // no list is on the screen, so its row stays as it was read
      server.say(server.world.other, "Or Saturday?");
      await pass();
      expect(chats.view.shown[0]).toMatchObject({ last: { words: "Or Saturday?" }, at: server.world.at(2).at });
      server.takeBack(server.world.other, 2);
      await pass();
      expect(chats.view.shown[0]?.last).toEqual({ as: "removed", mine: false });
    });

    test("takes no row whose chat isn't the one with the account it names, nor one that names the person themselves", async () => {
      for (const named of [b64u(made("bob", 32)), "me", "nobody"]) {
        const handset = handsetWith("Friday?", "Yes");
        const { server } = handset;
        server.changes({ with: named === "me" ? b64u(server.world.pair.me) : named });
        const chats = await started(handset);
        expect(chats.view, named).toMatchObject({ isRead: true, shown: [], hidden: [], unread: 0 });
        // a later copy that names another account takes nothing from the row held, kept or not
        server.changes({ with: samOf(handset) });
        chats.watch();
        await pass();
        const [held] = chats.view.shown;
        expect([held?.account, held?.unread], named).toEqual([samOf(handset), server.row.unread]);
        server.changes({ with: b64u(made("bob", 32)), unread: 9 });
        await pass();
        expect(chats.view.shown, named).toEqual([held]);
        chats.end();
        server.answer = () => Response.error();
        expect((await started(handset)).view.shown, named).toEqual([held]);
      }
    });

    test("shows no words of a contact whose keys the pin keeper found not to be the ones it knew", async () => {
      const handset = handsetWith("Friday?", "Yes");
      const chats = await started(handset);
      (await shown(chats, handset)).close();
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: true, words: "Yes" });
      handset.mismatched.set(new Set([samOf(handset)]));
      expect(chats.view.shown[0]?.last).toEqual({ as: "unchecked", mine: true });
      handset.mismatched.set(new Set());
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: true, words: "Yes" });
    });

    test("shows no word of a time when the two weren't linked, and no chat with nothing else in it", async () => {
      const handset = handsetWith("Friday?", "Yes", "Hello?", "Go away");
      handset.server.changes({ spans: [[2, 4]] });
      const chats = await started(handset);
      await shown(chats, handset);
      expect(chats.view.shown[0]).toMatchObject({ last: { as: "words", mine: true, words: "Yes" }, at: handset.server.world.at(2).at });
      const other = handsetWith("Hello?");
      other.server.changes({ spans: [[0, 1]] });
      expect((await started(other)).view).toMatchObject({ shown: [], isRead: true });
    });

    test("has its socket only while it is on a screen, whichever of them", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      expect(live(handset, "list")).toBe(0);
      const [one, two] = [chats.watch(), chats.watch()];
      await pass();
      expect(live(handset, "list")).toBe(1);
      one();
      one();
      expect(live(handset, "list")).toBe(1);
      two();
      expect(live(handset, "list")).toBe(0);
    });

    test("mutes and hides a chat by whose it is, and says when nobody answered", async () => {
      const handset = handsetWith("Hi");
      const [chats, sam] = [await started(handset), samOf(handset)];
      expect(await chats.setMuted(sam, true)).toBe(true);
      expect(chats.view).toMatchObject({ unread: 0, shown: [{ unread: 1, muted: true }] });
      expect(await chats.setHidden(sam, true)).toBe(true);
      expect(chats.view).toMatchObject({ shown: [], hidden: [{ account: sam, muted: true }] });
      expect(await chats.setHidden(sam, false)).toBe(true);
      expect(chats.view).toMatchObject({ shown: [{ account: sam }], hidden: [] });
      handset.server.answer = () => Response.error();
      expect(await chats.setMuted(sam, false)).toBe(false);
      expect(chats.view.shown[0]?.muted).toBe(true);
      expect(await chats.setMuted("nobody", true)).toBe(false);
    });

    test("tells each change once it is there, and is the same object until then", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      chats.watch();
      await pass();
      const { view } = chats;
      expect(chats.view).toBe(view);
      const seen: number[] = [];
      const stop = chats.subscribe(() => seen.push(chats.view.unread));
      handset.server.say(handset.server.world.other, "There?");
      expect([seen.at(-1), chats.view === view]).toEqual([2, false]);
      stop();
      const told = seen.length;
      handset.server.say(handset.server.world.other, "Hello?");
      expect(seen).toHaveLength(told);
    });

    test("counts what waits to be sent, over all chats, though none is open", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      const waiting = (words: string) => ({ id: made(words, 16), words, at: 1, with: "QmVu" });
      await handset.kept?.keepWaiting(handset.server.world.pair.chat, [waiting("One"), waiting("Two")]);
      await handset.kept?.keepWaiting("d.another", [waiting("Three")]);
      chats.end();
      expect((await started(handset)).view.unsent).toBe(3);
    });
  });

  describe("a chat", () => {
    test("is one for every screen that shows it, until the last of them is gone", async () => {
      const handset = handsetWith("Friday?", "Yes");
      const chats = await started(handset);
      const [one, two] = [await shown(chats, handset), await shown(chats, handset)];
      expect(live(handset, "chat")).toBe(1);
      expect(handset.server.asked.filter((each) => each === "pass")).toHaveLength(1);
      expect([short(one.view.rows), one.view === two.view]).toEqual([["Friday?", "Yes"], true]);
      one.close();
      one.close();
      expect(live(handset, "chat")).toBe(1);
      two.close();
      expect(live(handset, "chat")).toBe(0);
      const again = await shown(chats, handset);
      expect([short(again.view.rows), live(handset, "chat")]).toEqual([["Friday?", "Yes"], 1]);
    });

    test("is none with what is no account, nor with the person's own", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      expect([chats.open("sam"), chats.open(b64u(new Uint8Array(31))), chats.open(b64u(handset.server.world.pair.me))]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    });

    test("is known to be empty once it was read, and not before", async () => {
      const handset = handsetWith();
      handset.server.answer = (what) => (what.startsWith("messages") ? Response.error() : undefined);
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      expect(chat.view).toMatchObject({ rows: [], isEmpty: false, before: "none", writing: { may: true } });
      handset.server.answer = undefined;
      await pass(MINUTE);
      expect(chat.view).toMatchObject({ rows: [], isEmpty: true, isOffline: false });
      expect(chats.view.shown).toEqual([]);
    });

    test("opened before the phone's device did is there as soon as that is", async () => {
      const handset = handsetWith("Hi");
      const chats = createChats({ ...handset.source, ...handset.rest });
      ends.push(chats.start());
      const chat = chats.open(samOf(handset));
      expect([chats.view.stand, chat?.view.rows, chat?.view.isEmpty]).toEqual(["starting", [], false]);
      await pass();
      expect([chats.view.stand, short(chat?.view.rows)]).toEqual(["open", ["Hi"]]);
    });

    test("begins with its newest messages, and grows by what this phone has and then by what it reads", async () => {
      const handset = handsetWith(...Array.from({ length: 230 }, (_, at) => `${at + 1}`));
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      const span = (): string => [short(chat.view.rows)[0], short(chat.view.rows).at(-1), chat.view.rows.length, chat.view.before].join(" ");
      expect(span()).toBe("171 230 60 more");
      handset.server.asked.splice(0);
      // it doesn't let go of the first one when a new one comes
      handset.server.say(handset.server.world.other, "231");
      await pass();
      expect(span()).toBe("171 231 61 more");
      expect(handset.server.asked).toEqual([]);
      const read = handset.server.hold("messages");
      const seen: string[] = [];
      for (let times = 0; times < 6 && chat.view.before !== "none"; times += 1) {
        chat.older();
        chat.older();
        read.give();
        await pass();
        seen.push(span());
      }
      expect(seen.at(-1)).toBe("1 231 231 none");
      expect(handset.server.asked.filter((each) => each.startsWith("messages"))).toHaveLength(2);
      const rows = short(chat.view.rows);
      expect(rows).toEqual(Array.from({ length: 231 }, (_, at) => `${at + 1}`));
      chat.older();
      await pass();
      expect(span()).toBe("1 231 231 none");
    });

    test("says that what is before it is being read, and that there is more where nobody answers", async () => {
      const handset = handsetWith(...Array.from({ length: 130 }, (_, at) => `${at + 1}`));
      const chat = await shown(await started(handset), handset);
      chat.older();
      expect([chat.view.rows.length, chat.view.before]).toEqual([99, "more"]);
      const read = handset.server.hold("messages");
      handset.server.answer = (what) => (what.startsWith("messages") ? Response.error() : undefined);
      chat.older();
      await pass();
      expect(chat.view.before).toBe("reading");
      read.give();
      await pass();
      expect([chat.view.rows.length, chat.view.before]).toEqual([99, "more"]);
    });

    test("marks what the person saw as read, by the row they saw", async () => {
      const handset = handsetWith("One", "Two", "Three");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      expect(chats.view.unread).toBe(2);
      chat.read(chat.view.rows[0]?.key ?? "");
      await pass();
      expect(handset.server.row).toMatchObject({ read: 1, unread: 1 });
      chat.read("no such row");
      chat.read(chat.view.rows.at(-1)?.key ?? "");
      expect(chats.view.unread).toBe(0);
      await pass();
      expect(handset.server.row).toMatchObject({ read: 3, unread: 0 });
    });

    test("says why nothing may be written, or what it waits for", async () => {
      const handset = handsetWith("Hi");
      const { server } = handset;
      const chat = await shown(await started(handset), handset);
      expect(chat.view.writing).toEqual({ may: true });
      server.stand("waiting");
      expect(chat.view.writing).toEqual({ may: true, waits: "for_them" });
      server.stand("card_needed");
      expect(chat.view.writing).toEqual({ may: true });
      server.stand("paused");
      expect(chat.view.writing).toEqual({ may: true, waits: "for_computer" });
      server.stand(null);
      handset.mismatched.set(new Set([samOf(handset)]));
      expect(chat.view.writing).toEqual({ may: false, why: "link_again" });
      server.closes();
      expect(chat.view.writing).toEqual({ may: false, why: "closed" });
      server.goes();
      await pass();
      expect(chat.view.writing).toEqual({ may: false, why: "not_connected" });
    });

    test("waits for the computer the person's Sylo lives on, though every pass only reads then", async () => {
      const handset = handsetWith("Hi");
      handset.server.can = "read";
      handset.server.state = "paused";
      const chat = await shown(await started(handset), handset);
      expect(chat.view.writing).toEqual({ may: true, waits: "for_computer" });
      handset.server.stand(null);
      expect(chat.view.writing).toEqual({ may: false, why: "not_connected" });
    });

    test("shows what is kept with nobody to ask, says so, and takes what is written", async () => {
      const handset = handsetWith("Hi");
      const first = await started(handset);
      await shown(first, handset);
      first.end();
      handset.server.answer = () => Response.error();
      const chat = await shown(await started(handset), handset);
      expect(chat.view).toMatchObject({ isOffline: true, isEmpty: false, writing: { may: true } });
      expect(short(chat.view.rows)).toEqual(["Hi"]);
      handset.server.answer = undefined;
      await pass(MINUTE);
      expect(chat.view.isOffline).toBe(false);
    });
  });

  describe("a report from a chat", () => {
    test("carries a held message of theirs and the ones before it as the screen shows them, signed, with the cards; one of the person's own, none", async () => {
      const handset = handsetWith("Friday?", "Yes", "Come alone", "No");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      const [, , theirs, mine] = chat.view.rows;
      const report = chat.reported(theirs?.key);
      expect(report?.name).toBe(handset.server.world.pair.chat);
      expect(report?.messages.map((message) => [message.seq, message.mine, message.words])).toEqual([
        [1, false, "Friday?"],
        [2, true, "Yes"],
        [3, false, "Come alone"],
      ]);
      expect(report?.messages.at(-1)?.signed).toEqual(new TextEncoder().encode(`signed ${b64u(handset.server.world.at(3).id)}`));
      expect(report?.cards).toHaveLength(2);
      expect(chat.reported(mine?.key)).toBeUndefined();
      expect(chat.reported("no such row")).toBeUndefined();
      // of the person: from their newest message
      expect(chat.reported()?.messages.at(-1)?.words).toBe("Come alone");
    });

    test("never carries what came while the two weren't linked, as after a block lifted, which the screen never shows either", async () => {
      const handset = handsetWith("Friday?", "Yes", "Hello?", "Go away", "Back");
      handset.server.changes({ spans: [[2, 4]] });
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      expect(short(chat.view.rows)).toEqual(["Friday?", "Yes", "Back"]);
      expect(chat.reported()?.messages.map((message) => message.words)).toEqual(["Friday?", "Yes", "Back"]);
      expect(chat.reported()?.short).toBe(true);
    });
  });

  describe("when something ends", () => {
    test("chats ended while their store is read, which the device's keys answer later, let it go and begin nothing over it", async () => {
      const handset = handsetWith("Hi");
      // the store opens only when the test lets it, as a browser's key page answers by `postMessage`
      const opening = store.open;
      let give: (() => void) | undefined;
      store.open = () =>
        new Promise((resolve) => {
          give = () => resolve(opening());
        });
      const chats = await started(handset);
      expect([give !== undefined, chats.view.stand]).toEqual([true, "starting"]);
      chats.end();
      give?.();
      await pass(MINUTE);
      expect([handset.kept?.isOpen, chats.view.stand, live(handset, "list"), handset.server.asked]).toEqual([false, "starting", 0, []]);
    });

    test("a store that doesn't open is tried again by itself, and says meanwhile that it can't tell what waits", async () => {
      const handset = handsetWith("Hi");
      handset.opens = "shut";
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      expect(chats.view).toEqual({ stand: "shut", shown: [], hidden: [], isRead: false, unread: 0, unsent: undefined });
      expect(chat.view.writing).toEqual({ may: false, why: "shut" });
      expect(handset.server.asked).toEqual([]);
      handset.opens = "open";
      await pass(MINUTE);
      expect([chats.view.stand, chats.view.unsent, short(chat.view.rows)]).toEqual(["open", 0, ["Hi"]]);
    });

    test("a device that doesn't open is tried again too, at growing gaps, and not in the background", async () => {
      const handset = handsetWith("Hi");
      const device = handset.phone;
      handset.phone = undefined;
      const chats = await started(handset);
      expect(chats.view.stand).toBe("shut");
      await pass(5 * MINUTE);
      const tries = handset.asked;
      expect(tries).toBeGreaterThan(3);
      expect(tries).toBeLessThan(20);
      handset.presence.goes("away");
      await pass(30 * MINUTE);
      expect(handset.asked).toBe(tries);
      handset.phone = device;
      handset.presence.goes("back");
      await pass();
      expect(chats.view.stand).toBe("open");
    });

    test("a phone that can't keep chats says that a newer app may, and one that has no part in them", async () => {
      const old = handsetWith("Hi");
      old.opens = "none";
      expect((await started(old)).view).toMatchObject({ stand: "update", unsent: 0 });
      expect(old.server.asked).toEqual([]);
      const removed = handsetWith("Hi");
      removed.phone = "none";
      expect((await started(removed)).view.stand).toBe("update");
      expect(removed.server.asked).toEqual([]);
    });

    test("chats that are closed where the app is signed in are gone, and aren't asked for again in this run", async () => {
      const handset = handsetWith("Hi");
      handset.server.answer = () => refusal("not_available");
      const chats = await started(handset);
      expect(chats.view).toMatchObject({ stand: "closed", unsent: 0 });
      expect(handset.kept?.isOpen).toBe(false);
      const asked = handset.server.asked.length;
      handset.presence.goes("away");
      handset.presence.goes("back");
      await pass(10 * MINUTE);
      expect([chats.view.stand, handset.server.asked.length]).toEqual(["closed", asked]);
    });

    test("a lock-out made on this phone begins everything anew over the device that took the old one's place, under what is on the screen", async () => {
      const handset = handsetWith("Hi", "Hello");
      const chats = await started(handset);
      chats.watch();
      const chat = await shown(chats, handset);
      const before = handset.kept;
      handset.lockOut();
      await pass(MINUTE);
      expect([handset.kept === before, before?.isOpen, handset.kept?.isOpen]).toEqual([false, false, true]);
      expect([live(handset, "chat"), live(handset, "list"), handset.secretsDropped]).toEqual([1, 1, 1]);
      expect(short(chat.view.rows)).toEqual(["Hi", "Hello"]);
      handset.server.say(handset.server.world.other, "Still there?");
      await pass();
      expect(short(chat.view.rows)).toEqual(["Hi", "Hello", "Still there?"]);
      expect(chats.view.shown[0]?.last).toMatchObject({ words: "Still there?" });
    });

    test("the end of the run closes every socket, the secrets and the store, and asks nothing more", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      chats.watch();
      const chat = await shown(chats, handset);
      chats.end();
      expect([handset.server.live, handset.kept?.isOpen, handset.secretsDropped]).toEqual([[], false, 1]);
      const asked = handset.server.asked.length;
      handset.presence.goes("away");
      handset.presence.goes("back");
      await pass(30 * MINUTE);
      expect([handset.server.asked.length, chats.view.stand, chat.view.rows]).toEqual([asked, "starting", []]);
    });

    test("a store that shuts in the middle keeps the screen from writing until it opens again", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      const read = vi.spyOn(handset.kept as KeptChats, "place").mockImplementation(() => {
        throw new ChatsShut();
      });
      chat.close();
      const again = await shown(chats, handset);
      expect(again.view.writing).toEqual({ may: false, why: "shut" });
      expect(chats.view.shown[0]?.last).toEqual({ as: "unread_here", mine: false });
      read.mockRestore();
      await pass(MINUTE);
      expect([again.view.writing, short(again.view.rows)]).toEqual([{ may: true }, ["Hi"]]);
    });
  });

  describe("writing", () => {
    /** The rows in short with how the person's own stand: the words, and their state where they have one. */
    const stated = (rows: readonly ChatRow[] | undefined): readonly string[] =>
      (rows ?? []).map((row) => (row.is === "words" ? `${row.words}${row.state === undefined ? "" : `: ${row.state}`}` : `(${row.is})`));

    test("a message stands as sending at once, then as sent once the chain holds it, and the count of what signing out loses follows it", async () => {
      const handset = handsetWith("Friday?", "Yes");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes: sent"]);
      handset.server.answer = (what) => (what === "messages" ? Response.error() : undefined);
      expect(chat.send("At eight")).toBe(true);
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes", "At eight: sending"]);
      expect(chats.view.unsent).toBe(1);
      await pass();
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes", "At eight: waiting"]);
      handset.server.answer = undefined;
      await pass(MINUTE);
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes", "At eight: sent"]);
      expect(chats.view.unsent).toBe(0);
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: true, words: "At eight" });
    });

    test("a row keeps its key from the moment it is written to the moment the chain holds it, and answers name a message by its id", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      const [friday] = chat.view.rows;
      expect(chat.send("Yes", friday?.key)).toBe(true);
      const key = chat.view.rows.at(-1)?.key;
      await pass();
      expect(chat.view.rows.at(-1)).toMatchObject({ key, is: "words", words: "Yes", state: "sent", answers: { key: friday?.key, words: "Friday?" } });
      expect(chat.send("No", "seq:1")).toBe(false);
    });

    test("one that fails says so, is tried again from the screen by its row, and is taken back by its row", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      handset.server.answer = (what) => (what === "messages" ? refusal("day_full") : undefined);
      chat.send("Yes");
      await pass(MINUTE);
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes: failed"]);
      expect(chats.view.unsent).toBe(1);
      handset.server.answer = undefined;
      chat.retry(chat.view.rows.at(-1)?.key ?? "");
      await pass();
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes: sent"]);
      chat.remove(chat.view.rows.at(-1)?.key ?? "");
      expect(stated(chat.view.rows)).toEqual(["Friday?", "(removed)"]);
      await pass();
      expect(stated(chat.view.rows)).toEqual(["Friday?", "(removed)"]);
      expect(handset.server.world.at(2).removal).toBeDefined();
    });

    test("one the chat said it took and its chain doesn't hold stands as sending, and isn't counted as lost", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      handset.server.answer = (what) => (what === "messages" ? Response.json({ seq: 2, at: 1, run: b64u(new Uint8Array(32)) }) : undefined);
      chat.send("Yes");
      await pass(MINUTE);
      expect(stated(chat.view.rows)).toEqual(["Friday?", "Yes: sending"]);
      expect(chats.view.unsent).toBe(0);
    });

    test("reads the card it holds of the contact once a minute at most, however much is sent", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      for (const words of ["One", "Two", "Three"]) {
        chat.send(words);
      }
      await pass();
      expect([short(chat.view.rows), handset.cardsRead]).toEqual([["Friday?", "One", "Two", "Three"], 1]);
      await pass(MINUTE);
      chat.send("Four");
      await pass();
      expect(handset.cardsRead).toBe(2);
    });

    test("a removal that hasn't gone counts among what signing out loses", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      chat.send("Yes");
      await pass();
      handset.server.answer = (what) => (what === "removals" ? Response.error() : undefined);
      chat.remove(chat.view.rows.at(-1)?.key ?? "");
      await pass();
      expect(chats.view.unsent).toBe(1);
      handset.server.answer = undefined;
      await pass(MINUTE);
      expect(chats.view.unsent).toBe(0);
    });

    test("nothing is taken where the person may not write", async () => {
      const handset = handsetWith("Friday?");
      handset.server.can = "read";
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      expect(chat.view.writing).toEqual({ may: false, why: "not_connected" });
      expect([chat.send("Yes"), chats.view.unsent]).toEqual([false, 0]);
    });

    test("what waited goes when the app starts again, with no screen to show the chat, which is let go of after", async () => {
      const handset = handsetWith("Friday?");
      const first = await started(handset);
      const chat = await shown(first, handset);
      handset.server.answer = (what) => (what === "messages" ? Response.error() : undefined);
      chat.send("Yes");
      await pass();
      chat.close();
      expect(first.view.unsent).toBe(1);
      first.end();
      expect(handset.server.world.rows).toHaveLength(1);
      handset.server.answer = undefined;
      const chats = await started(handset);
      await pass(MINUTE);
      expect(handset.server.world.rows.map(({ seq }) => seq)).toEqual([1, 2]);
      expect([chats.view.unsent, live(handset, "chat")]).toEqual([0, 0]);
    });

    test("what waits goes on with the app in front once the chat's last screen is gone, which then lets the chat go", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const chat = await shown(chats, handset);
      handset.server.answer = (what) => (what === "messages" ? Response.error() : undefined);
      chat.send("Yes");
      await pass();
      chat.close();
      await pass(MINUTE);
      expect([live(handset, "chat"), handset.server.world.rows.length]).toEqual([1, 1]);
      handset.server.answer = undefined;
      await pass(MINUTE);
      expect([handset.server.world.rows.length, chats.view.unsent, live(handset, "chat")]).toEqual([2, 0, 0]);
    });

    test("whether a contact can get messages is what their record says of their talk card", async () => {
      const handset = handsetWith("Friday?");
      const chats = await started(handset);
      const sam = samOf(handset);
      expect([chats.reach(sam), chats.reach(b64u(handset.server.world.pair.me)), chats.reach("nobody")]).toEqual([undefined, undefined, undefined]);
      await pass();
      expect(chats.reach(sam)).toBe("yes");
      handset.served.delete(sam);
      await pass(11 * MINUTE);
      expect(chats.reach(sam)).toBe("yes");
      await pass();
      expect(chats.reach(sam)).toBe("not_yet");
    });
  });

  describe("a nudge once the backend took a block, an unblock or a removal (rule 25)", () => {
    test("goes to the person's own object once, names nobody, and is sent once more only when no answer came", async () => {
      const handset = handsetWith("Hi");
      const chats = await started(handset);
      const sets = (): number => handset.server.asked.filter((what) => what === "set").length;
      chats.fresh();
      await pass();
      expect([handset.server.nudges, sets()]).toEqual([1, 1]);
      handset.server.answer = (what) => (what === "set" ? Response.error() : undefined);
      chats.fresh();
      await pass();
      expect(sets()).toBe(3);
      for (const code of ["unavailable", "unauthenticated", "full_device_required"] as const) {
        handset.server.answer = (what) => (what === "set" ? refusal(code) : undefined);
        chats.fresh();
        await pass();
      }
      expect(sets()).toBe(6);
      // with nothing that signs for the account there is nothing to send
      handset.server.answer = undefined;
      handset.signs = undefined;
      chats.fresh();
      await pass();
      expect([handset.server.nudges, sets()]).toEqual([1, 6]);
    });
  });

  describe("before a contact is forgotten at a Sylo on the person's computer", () => {
    test("their own object is told to keep the chat in the list, and only an answer lets the removal go on", async () => {
      const handset = handsetWith("Hi");
      const [chats, sam] = [await started(handset), samOf(handset)];
      handset.isAtHome = true;
      handset.server.changes({ hidden: true });
      handset.server.answer = () => Response.error();
      expect(await chats.keepListed(sam)).toBe(false);
      for (const code of ["unavailable", "unauthenticated"] as const) {
        handset.server.answer = () => refusal(code);
        expect(await chats.keepListed(sam), code).toBe(false);
      }
      handset.server.answer = undefined;
      expect(await chats.keepListed(sam)).toBe(true);
      expect(handset.server.row.hidden).toBe(false);
      for (const code of ["not_found", "not_available"] as const) {
        handset.server.answer = () => refusal(code);
        expect(await chats.keepListed(sam), code).toBe(true);
      }
    });

    test("it waits for a device that can sign, whatever the store does, and asks nothing for a Sylo in the cloud", async () => {
      const handset = handsetWith("Hi");
      handset.opens = "shut";
      const [chats, sam] = [await started(handset), samOf(handset)];
      expect(await chats.keepListed(sam)).toBe(true);
      expect(handset.server.asked).toEqual([]);
      // a Sylo in the cloud needs nothing signed here, so a session that isn't the account's doesn't hold the removal up
      const signs = handset.signs;
      handset.signs = undefined;
      expect(await chats.keepListed(sam)).toBe(true);
      // a device that doesn't open can't say where the Sylo lives
      const phone = handset.phone;
      handset.phone = undefined;
      expect(await chats.keepListed(sam)).toBe(false);
      // one with no part in chats, as a phone whose core is older than the talk keys, still says it from its own chain: in the cloud the removal goes on
      handset.phone = "none";
      expect(await chats.keepListed(sam)).toBe(true);
      handset.isAtHome = true;
      expect(await chats.keepListed(sam)).toBe(false);
      handset.isAtHome = false;
      handset.whereUnknown = true;
      expect(await chats.keepListed(sam)).toBe(false);
      handset.whereUnknown = false;
      handset.phone = phone;
      expect(handset.server.asked).toEqual([]);
      handset.isAtHome = true;
      expect(await chats.keepListed(sam)).toBe(false);
      handset.signs = signs;
      expect(await chats.keepListed(sam)).toBe(true);
      expect(handset.server.asked).toEqual(["set"]);
    });
  });

  describe("the alert keys", () => {
    /** Sam as this device holds them: their card's name, the card held and the identity of their pin. */
    const samHeld = ({ server }: Handset, more: Partial<AlertCandidate> = {}): AlertCandidate => {
      const { other } = server.world;
      return {
        account: b64u(other.account),
        name: "Sam Lee",
        held: { rotations: other.card.rotations, n: other.card.n },
        conflict: false,
        pin: { identity: other.identity, rotations: other.rotations },
        ...more,
      };
    };
    const itemOf = async (chats: OwnChats) => {
      const item = await chats.alertItem();
      if (item === undefined || item === "none") {
        throw new Error(`no item: ${String(item)}`);
      }
      return item;
    };
    const sealed = (bytes: Uint8Array | undefined) => (bytes === undefined ? undefined : JSON.parse(new TextDecoder().decode(bytes)));

    test("are sealed by the secrets of the account's newest card, with the contacts held and nobody blocked", async () => {
      const handset = handsetWith("Hi");
      const kim = { ...samHeld(handset), account: b64u(made("kim", 32)), name: "Kim" };
      handset.alertPeople = () => ({
        candidates: [samHeld(handset), kim, samHeld(handset, { account: b64u(made("ana", 32)), name: undefined })],
        blocked: new Set([kim.account]),
      });
      const chats = await started(handset);
      const item = await itemOf(chats);
      const pk = new Uint8Array(65).fill(4);
      const { me, other } = handset.server.world;
      expect(sealed(await item.seal(pk))).toEqual({
        to: b64u(pk),
        card: b64u(me.card.bytes),
        people: [[b64u(other.account), other.card.rotations, other.card.n, "Sam Lee"]],
      });
      expect(handset.talks[0]?.made).toContain("alert keys");
      // the same contacts under the same card mark the same item; a new name doesn't
      expect((await itemOf(chats)).marks).toBe(item.marks);
      handset.alertPeople = () => ({ candidates: [samHeld(handset, { name: "Sam L." })], blocked: new Set() });
      expect((await itemOf(chats)).marks).not.toBe(item.marks);
    });

    test("are made anew under the next card after a lock-out on this phone", async () => {
      const handset = handsetWith("Hi");
      handset.alertPeople = () => ({ candidates: [samHeld(handset)], blocked: new Set() });
      const chats = await started(handset);
      const before = (await itemOf(chats)).marks;
      handset.lockOut();
      await pass(MINUTE);
      const after = await itemOf(chats);
      expect(after.marks).not.toBe(before);
      expect(sealed(await after.seal(new Uint8Array(65)))?.card).toBe(b64u(handset.server.world.me.card.bytes));
      expect(handset.talks[1]?.made).toContain("alert keys");
    });

    test("are none for a phone with no part in chats or whose chats were closed, and can't be told while the contacts can't be read or where the build opens no alerts", async () => {
      const handset = handsetWith("Hi");
      handset.alertPeople = () => undefined;
      const chats = await started(handset);
      expect(await chats.alertItem()).toBeUndefined();
      handset.alertPeople = "absent";
      expect(await chats.alertItem()).toBeUndefined();
      handset.phone = "none";
      chats.end();
      const again = await started(handset);
      expect(await again.alertItem()).toBe("none");
      // chats closed where the app is signed in: none either
      const closed = handsetWith("Hi");
      closed.alertPeople = () => ({ candidates: [], blocked: new Set() });
      closed.server.answer = () => refusal("not_available");
      const shut = await started(closed);
      expect([shut.view.stand, await shut.alertItem()]).toEqual(["closed", "none"]);
    });
  });

  describe("off", () => {
    test.for([
      { enabled: false, desktop: false, place: "phone" },
      { enabled: false, desktop: true, place: "phone" },
      { enabled: true, desktop: false, place: "web" },
      { enabled: true, desktop: true, place: "web" },
      { enabled: true, desktop: false, place: "desktop" },
      { enabled: false, desktop: true, place: "desktop" },
    ] as const)("or in a browser, or in the desktop app's window without its own switch, there are none, and nothing is asked: %o", async (where) => {
      const handset = handsetWith("Hi");
      const source = vi.fn(() => handset.source);
      const chats = chatsHere({ ...handset.rest, ...where, source });
      await pass(MINUTE);
      expect([chats, source.mock.calls, handset.server.asked, handset.asked]).toEqual([undefined, [], [], 0]);
      expect(chatsHere({ ...handset.rest, enabled: true, desktop: false, place: "phone", source: () => undefined })).toBeUndefined();
      expect(chatsHere({ ...handset.rest, enabled: true, desktop: false, place: "phone", source })).toBeDefined();
    });
  });

  describe("in the desktop app's window", () => {
    test("are made, behind both switches, from what its device gives, as a phone's are, and read and kept as a phone's", async () => {
      const handset = handsetWith("Hi");
      const source = vi.fn(() => handset.source);
      const chats = chatsHere({ ...handset.rest, enabled: true, desktop: true, place: "desktop", source });
      if (chats === undefined) {
        throw new Error("no chats in the window");
      }
      expect(source).toHaveBeenCalledTimes(1);
      ends.push(chats.start());
      await pass();
      expect(chats.view).toMatchObject({ stand: "open", isRead: true, unread: 1 });
      const chat = await shown(chats, handset);
      expect(chats.view.shown[0]?.last).toEqual({ as: "words", mine: false, words: "Hi" });
      chat.close();
    });

    // rule 54: the window's alerts read a chat with no socket, so the chat's object counts it open on no device and the person's phone still rings
    test("reads the newest message for an alert with no socket, while the window is hidden too, and a screen that opens the chat opens its socket", async () => {
      const handset = handsetWith("Friday?", "Yes", "Great");
      const chats = chatsHere({ ...handset.rest, enabled: true, desktop: true, place: "desktop", source: () => handset.source });
      if (chats === undefined) {
        throw new Error("no chats in the window");
      }
      ends.push(chats.start());
      await pass();
      chats.watch();
      await pass();
      handset.presence.goes("away");
      await pass();
      expect(live(handset, "list")).toBe(1);
      const peeked = chats.peek(samOf(handset));
      await pass();
      expect(await peeked).toEqual({ seq: 3, words: "Great" });
      expect(live(handset, "chat")).toBe(0);
      expect(handset.server.asked.filter((what) => what === "live")).toEqual([]);
      handset.presence.goes("back");
      await pass();
      const chat = await shown(chats, handset);
      expect(live(handset, "chat")).toBe(1);
      expect(short(chat.view.rows)).toEqual(["Friday?", "Yes", "Great"]);
      // with a screen on it, a quiet read takes what the screen holds, and its socket stays
      expect(await chats.peek(samOf(handset))).toEqual({ seq: 3, words: "Great" });
      expect(live(handset, "chat")).toBe(1);
      chat.close();
    });

    test("reads nothing for an alert where the newest message is the person's own", async () => {
      const handset = handsetWith("Friday?", "Yes");
      const chats = await started(handset);
      expect(await chats.peek(samOf(handset))).toBeUndefined();
      expect(live(handset, "chat")).toBe(0);
    });
  });
});
