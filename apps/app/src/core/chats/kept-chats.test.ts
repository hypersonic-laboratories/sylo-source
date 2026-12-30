// The store of chats on this device: what it keeps lasts as long as the account's device does here, is nothing to whoever has the phone's files, and is
// whole after a stop or a full disk at any write.
import type { ChatListRow } from "@sylo/protocol/chat";
import { describe, expect, test } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { type ChatHead, type ChatOpener, HeldChat } from "./held-chat.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { asRow, b64u, made, World, without } from "./test-world.ts";

const CHAT = "d.8Tvc0rD2Hl3hWjyaprAw5-GgTY1Tk5-h1lP0Bd-bRn8";
const words = (text: string) => ({ id: made(text, 16), words: text, at: 5, with: "QmVu" });
const listed: ChatListRow = {
  chat: CHAT,
  with: "sam",
  newest: { seq: 3, at: 7 } as unknown as ChatListRow["newest"],
  read: { seq: 1, count: 1 } as unknown as ChatListRow["read"],
  unread: 2,
  muted: false,
  hidden: false,
  gone: false,
  spans: [],
  rev: 4,
} as ChatListRow;

/** One thing a device is given of its chat. */
type Step = (held: HeldChat) => Promise<unknown>;

/** A chat as a device is given it, step by step, and what it reads when it goes on from what it has. */
interface Given {
  readonly world: World;
  readonly steps: readonly Step[];
  readonly goOn: Step;
  /** How many writes the steps take. */
  readonly writes: number;
}

/** For a test that reads a chat again for each write of the store: seconds here, more on a slower machine. */
const SLOW_MS = 60_000;

describe("the store of chats", () => {
  test("keeps the list, what waits to be sent in its order, and the read places, over a restart", async () => {
    const shelf = new MemoryShelf();
    const store = storeOn(shelf);
    expect([store.list(), store.reads(), store.waiting(CHAT), store.waitingChats()]).toEqual([[], {}, [], []]);
    const waiting = [{ ...words("One"), reply: made("a message", 16) }, words("Two")];
    expect(await store.keepList([listed])).toBe(true);
    expect(await store.keepReads({ [CHAT]: { seq: 2, count: 1 } })).toBe(true);
    expect(await store.keepWaiting(CHAT, waiting)).toBe(true);
    const again = storeOn(shelf);
    expect(again.list()).toEqual([listed]);
    expect(again.reads()).toEqual({ [CHAT]: { seq: 2, count: 1 } });
    expect(again.waiting(CHAT)).toEqual(waiting);
    expect(again.waitingChats()).toEqual([CHAT]);
    expect(await again.keepWaiting(CHAT, [])).toBe(true);
    expect(storeOn(shelf).waitingChats()).toEqual([]);
  });

  test("says when a write isn't kept, and still has what was there", async () => {
    const shelf = new MemoryShelf();
    const store = storeOn(shelf);
    expect(await store.keepWaiting(CHAT, [words("One")])).toBe(true);
    shelf.room = shelf.writes;
    expect(await store.keepWaiting(CHAT, [words("One"), words("Two")])).toBe(false);
    expect(store.waiting(CHAT)).toEqual([words("One")]);
    expect(storeOn(shelf).waiting(CHAT)).toEqual([words("One")]);
  });

  test("takes a first write for kept only once the shelf can find it again", async () => {
    const shelf = new MemoryShelf();
    // the chats' numbers go down with their index, then the words, and the index that would name them doesn't
    shelf.room = 3;
    expect(await storeOn(shelf).keepWaiting(CHAT, [words("One")])).toBe(false);
    expect(storeOn(shelf).waiting(CHAT)).toEqual([]);
  });

  test("takes nothing for kept in a chat whose number the shelf refused", async () => {
    const shelf = new MemoryShelf();
    shelf.refused = 1;
    const store = storeOn(shelf);
    expect(await store.keepWaiting(CHAT, [words("One")])).toBe(false);
    expect(await store.keepWaiting(CHAT, [words("One")])).toBe(true);
    expect(storeOn(shelf).waiting(CHAT)).toEqual([words("One")]);
  });

  test("writes a slot it has already with one write, and reads none of a form it doesn't know", async () => {
    const shelf = new MemoryShelf();
    const store = storeOn(shelf);
    await store.keepReads({ [CHAT]: { seq: 1, count: 1 } });
    const before = shelf.writes;
    await store.keepReads({ [CHAT]: { seq: 2, count: 2 } });
    expect(shelf.writes).toBe(before + 1);
    const kept = new TextDecoder().decode(shelf.getBytes("s:1"));
    expect(kept).toContain('"form":1');
    shelf.setBytes("s:1", new TextEncoder().encode(kept.replace('"form":1', '"form":2')));
    expect(storeOn(shelf).reads()).toEqual({});
  });

  test("never takes one chat's words for another's, though the list of chats was lost and their numbers begin again", async () => {
    const shelf = new MemoryShelf();
    await storeOn(shelf).keepWaiting(CHAT, [words("For Sam alone")]);
    // the list of chats: the first slot written after the owner and the index
    shelf.setBytes("s:1", new TextEncoder().encode("{}"));
    const store = storeOn(shelf);
    expect(store.waiting(CHAT)).toEqual([]);
    expect(await store.keepReads({})).toBe(true);
    await store.place("d.another").keepMessages(0, []);
    expect(store.waiting("d.another")).toEqual([]);
    expect(storeOn(shelf).waiting("d.another")).toEqual([]);
  });

  test("lets nothing go for room", async () => {
    const shelf = new MemoryShelf();
    const store = storeOn(shelf);
    const long = "word ".repeat(400_000);
    for (const each of ["a", "b", "c", "d", "e", "f"]) {
      expect(await store.keepWaiting(`d.${each}`, [words(long)])).toBe(true);
    }
    expect(storeOn(shelf).waitingChats()).toHaveLength(6);
  });

  test("reads as empty and takes nothing once closed", async () => {
    const store = storeOn(new MemoryShelf());
    await store.keepWaiting(CHAT, [words("One")]);
    store.close();
    expect(store.waiting(CHAT)).toEqual([]);
    expect(await store.keepWaiting(CHAT, [words("Two")])).toBe(false);
    expect(await store.keepWaiting(CHAT, [])).toBe(false);
  });
});

describe.skipIf(noPhoneCore)("a chat in the store", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  /** Opens the messages of the epochs in `sets`, each once by the core for all the times these tests ask; `shut` has a set of it that doesn't open. */
  function openerFor(of: World): (sets?: readonly number[], shut?: number) => ChatOpener {
    const answers = new Map<string, ReturnType<ChatOpener["open"]>>();
    const { opener: real } = of;
    return (sets, shut) => ({
      open: (message) => {
        if (message.epoch === shut || sets?.includes(message.epoch) === false) {
          return Promise.resolve({ ok: false, code: message.epoch === shut ? "shut" : "no_set" });
        }
        const answer = answers.get(b64u(message.id)) ?? real.open(message);
        answers.set(b64u(message.id), answer);
        return answer;
      },
    });
  }

  /** A chat of many log entries and messages, over more than one slot of each. The first page a device gets has messages that name entries past its log. */
  function long(): Given {
    const world = World.open(core as NonNullable<typeof core>);
    for (let at = 1; at <= 120; at += 1) {
      world.say(at % 2 === 0 ? world.me : world.other, `Message ${at}`);
      if (at % 4 === 0) {
        const person = at % 8 === 0 ? world.me : world.other;
        person.nextCard();
        world.enter(person);
      }
    }
    const rows = world.rows.map(asRow);
    const entries = world.entries.map(b64u);
    const opener = openerFor(world)();
    return {
      world,
      steps: [
        (held) => held.takeEntries(1, entries.slice(0, 20), opener),
        (held) => held.takeNewer(rows.slice(60, 100), opener),
        (held) => held.takeEntries(21, entries.slice(20), opener),
        (held) => held.takeNewer(rows.slice(100), opener),
        (held) => held.takeOlder(rows.slice(0, 61), opener),
      ],
      goOn: async (held) => {
        await held.takeEntries(1, entries, opener);
        await held.takeNewer(rows.slice(held.newest.seq), opener);
        await held.takeOlder(rows.slice(0, held.low - 1), opener);
        await held.openAgain(opener);
      },
      writes: 19,
    };
  }

  /**
   * A short chat in which nothing comes in its order: key sets after the messages they open, and one that is shut at first; words taken back with a card the log
   * hasn't got yet, words that were shown and words that weren't opened; an envelope that is gone; a message of a newer form and one that is nobody's; a line that
   * moves without its statements; and the mark of a deleted account.
   */
  function late(): Given {
    const world = World.open(core as NonNullable<typeof core>);
    const { me, other } = world;
    world.say(other, "One");
    world.say(me, "Two");
    world.say(other, "Three");
    const ends = world.lines;
    other.nextCard();
    world.enter(other);
    world.renew();
    world.say(other, "Four");
    world.say(me, "Five");
    world.take(world.strange(other, "from a later version"));
    world.take(world.message(me, "Nobody's", { talk: made("another key") }), true);
    const takenBack = [1, 4].map((seq) => world.at(seq));
    me.nextCard();
    world.enter(me);
    world.renew();
    world.say(me, "Eight");
    world.say(other, "Nine");
    other.nextCard();
    const [one, four] = takenBack.map(({ id }) => b64u(world.removal(other, id)));
    world.enter(other);
    world.say(other, "Ten");
    const rows = world.rows.map(asRow);
    const gone = rows.map((row) => (row.seq === 3 ? asRow(without(world.at(3))) : row));
    const entries = world.entries.map(b64u);
    const by = openerFor(world);
    other.restate();
    const ahead = { ...world.lines, pins: [other.known(1, false)] };
    const now = {
      newest: { seq: world.newest.seq, run: b64u(world.newest.run) },
      log: { n: world.log.n, id: b64u(world.log.id) },
      gone: true,
      removals: { n: 2, id: b64u(world.at(4).id) },
    };
    const numbered = [
      { n: 1, seq: 1, id: b64u(world.at(1).id), removal: one ?? "" },
      { n: 2, seq: 4, id: b64u(world.at(4).id), removal: four ?? "" },
    ];
    // what its object says to whoever asks at the end: the two that were taken back have their removal in the envelope's place
    const asked = gone.map((row) => {
      const removal = new Map([
        [1, one],
        [4, four],
      ]).get(row.seq);
      const { envelope: _, ...bare } = row;
      return removal === undefined ? row : { ...bare, removal };
    });
    return {
      world,
      steps: [
        (held) => held.takeLines(ends),
        (held) => held.takeEntries(1, entries.slice(0, 2), by([])),
        (held) => held.takeNewer(gone.slice(1, 7), by([])),
        (held) => held.openAgain(by([1])),
        (held) => held.takeOlder(gone.slice(0, 2), by([1])),
        (held) => held.takeRemovals(numbered.slice(0, 1)),
        (held) => held.takeRemovals(numbered.slice(1)),
        (held) => held.takeEntries(3, entries.slice(2, 4), by([1, 2])),
        (held) => held.takeLines(ahead),
        (held) => held.takeNewer(gone.slice(7, 9), by([1, 2])),
        (held) => held.takeLines(world.lines),
        (held) => held.openAgain(by(undefined, 3)),
        (held) => held.takeEntries(5, entries.slice(4), by(undefined, 3)),
        (held) => held.takeNewer(gone.slice(9), by(undefined, 3)),
        (held) => held.takeEpoch(3),
        (held) => held.openAgain(by()),
        (held) => held.takeNow(now),
      ],
      goOn: async (held) => {
        await held.takeLines(world.lines);
        await held.takeEntries(1, entries, by());
        // it asks for the removals by their numbers alone: a message held isn't read again
        await held.takeNewer(asked.slice(held.newest.seq === 0 ? 1 : held.newest.seq), by(), now.removals);
        await held.takeOlder(asked.slice(0, held.low - 1), by());
        await held.takeRemovals(numbered.slice(held.removals), { after: held.removals });
        await held.openAgain(by());
        await held.takeEpoch(3);
        await held.takeNow(now);
      },
      writes: 34,
    };
  }

  const given = [
    ["with many messages", long()],
    ["where nothing comes in its order", late()],
  ] as const;
  const [[, first]] = given;
  const { world } = first;
  const give = async (held: HeldChat, all: readonly Step[] = first.steps): Promise<void> => {
    for (const step of all) {
      await step(held);
    }
  };
  /** The chat as a start opens it: once what holding it against the lines changed is kept. */
  const openOf = (of: World, shelf: MemoryShelf): Promise<HeldChat> => HeldChat.open(core, of.pair, storeOn(shelf).place(of.pair.chat), of.lines);
  const open = (shelf: MemoryShelf): Promise<HeldChat> => openOf(world, shelf);
  const seen = (held: HeldChat): unknown => ({
    low: held.low,
    newest: held.newest,
    log: held.log?.n,
    entries: held.raw.map(b64u),
    stand: held.stand,
    shown: Array.from({ length: held.newest.seq - held.low + 1 }, (_, at) => held.shown(held.low + at)),
  });
  /** Every message that is held, with what stands in its place. */
  const standing = (held: HeldChat): readonly string[] =>
    Array.from({ length: held.newest.seq - held.low + 1 }, (_, at) => `${held.low + at} ${held.shown(held.low + at).as}`);
  const wholeOf = async (chat: Given): Promise<unknown> => {
    const held = await openOf(chat.world, new MemoryShelf());
    await give(held, chat.steps);
    return seen(held);
  };
  const whole = await wholeOf(first);

  test("enters each state a message can wait in, or end in", async () => {
    const { steps: all, world: of } = late();
    const held = await openOf(of, new MemoryShelf());
    const stood = new Set<string>();
    for (const step of all) {
      await step(held);
      for (const each of standing(held)) {
        stood.add(each);
      }
    }
    const ways = (seq: number): string[] => [...stood].filter((each) => each.startsWith(`${seq} `)).map((each) => each.slice(`${seq} `.length));
    expect(Array.from({ length: 10 }, (_, at) => ways(at + 1))).toEqual([
      ["words", "removed"],
      ["words"],
      ["missing", "gone"],
      ["later", "words", "removed"],
      ["later", "words"],
      ["later", "unknown"],
      ["later", "unchecked"],
      ["later", "unchecked", "words"],
      ["later", "unchecked", "words"],
      ["unchecked", "words"],
    ]);
  });

  test("is all there after a restart", async () => {
    const shelf = new MemoryShelf();
    const held = await open(shelf);
    await give(held);
    expect(held.newest.seq).toBe(120);
    expect(held.low).toBe(1);
    expect(seen(held)).toEqual(whole);
    expect(seen(await open(shelf))).toEqual(whole);
  });

  test.for(given)("%s is whole after a stop at any write, and ends as it would have", { timeout: SLOW_MS }, async ([, chat]) => {
    const all = await wholeOf(chat);
    const stood = new Set<string>();
    const straight = new MemoryShelf();
    const once = await openOf(chat.world, straight);
    for (const step of chat.steps) {
      await step(once);
      for (const each of standing(once)) {
        stood.add(each);
      }
    }
    expect(straight.writes).toBe(chat.writes);
    for (let room = 0; room < chat.writes; room += 1) {
      const shelf = new MemoryShelf();
      shelf.room = room;
      await give(await openOf(chat.world, shelf), chat.steps);
      // the app ended here: what it goes on from is a chat as it stood at some moment before, and each message stands as it once did
      shelf.room = Number.POSITIVE_INFINITY;
      const next = await openOf(chat.world, shelf);
      expect(next.stand).not.toBe("broken");
      expect(standing(next).filter((each) => !stood.has(each))).toEqual([]);
      await chat.goOn(next);
      expect(seen(next)).toEqual(all);
      expect(seen(await openOf(chat.world, shelf))).toEqual(all);
    }
  });

  test.for(given)("%s is whole when the disk refuses any one write, and at a restart at once after it", { timeout: SLOW_MS }, async ([, chat]) => {
    const all = await wholeOf(chat);
    for (let refused = 1; refused <= chat.writes; refused += 1) {
      const shelf = new MemoryShelf();
      shelf.refused = refused;
      const held = await openOf(chat.world, shelf);
      await give(held, chat.steps);
      const next = await openOf(chat.world, shelf);
      await chat.goOn(next);
      expect(seen(next)).toEqual(all);
      // and the one that went on writes what was refused with its next look
      await held.takeLines(chat.world.lines);
      expect(seen(held)).toEqual(all);
      expect(seen(await openOf(chat.world, shelf))).toEqual(all);
    }
  });

  test("is whole after a disk that refused one write took the next ones, and then the app ended", { timeout: SLOW_MS }, async () => {
    const [, [, chat]] = given;
    const all = await wholeOf(chat);
    for (let refused = 1; refused < chat.writes; refused += 1) {
      for (let more = 1; more <= 4; more += 1) {
        const shelf = new MemoryShelf();
        shelf.refused = refused;
        shelf.room = refused + more;
        await give(await openOf(chat.world, shelf), chat.steps);
        shelf.room = Number.POSITIVE_INFINITY;
        const next = await openOf(chat.world, shelf);
        await chat.goOn(next);
        expect(seen(next)).toEqual(all);
      }
    }
  });

  test("keeps going while the disk is full, and writes all of it once there is room", async () => {
    const shelf = new MemoryShelf();
    const held = await open(shelf);
    const [begin, ...rest] = first.steps;
    await begin?.(held);
    shelf.room = shelf.writes;
    for (const step of rest) {
      await step(held);
    }
    expect(seen(held)).toEqual(whole);
    shelf.room = Number.POSITIVE_INFINITY;
    await held.takeLines(world.lines);
    expect(seen(await open(shelf))).toEqual(whole);
  });

  test("writes a head that was refused when it is given again, though nothing in it moved", async () => {
    const shelf = new MemoryShelf();
    const place = storeOn(shelf).place(CHAT);
    const head: ChatHead = {
      low: 1,
      before: made("before"),
      newest: { seq: 0, run: made("run") },
      log: null,
      stand: "whole",
      cards: [],
      epoch: 1,
      closed: [],
      removals: { n: 0 },
      gone: false,
    };
    expect(await place.keepHead(head)).toBe(true);
    shelf.refused = shelf.writes + 1;
    expect(await place.keepHead({ ...head, epoch: 2 })).toBe(false);
    expect(await place.keepHead({ ...head, epoch: 2 })).toBe(true);
    expect(storeOn(shelf).place(CHAT).head()?.epoch).toBe(2);
  });

  test("let go of, writes its head again though it is the same one", async () => {
    const store = storeOn(new MemoryShelf());
    const place = store.place(CHAT);
    await HeldChat.open(core, world.pair, place, world.lines);
    const head = place.head();
    await store.forget(CHAT);
    expect(place.head()).toBeUndefined();
    await HeldChat.open(core, world.pair, place, world.lines);
    expect(place.head()).toEqual(head);
  });

  test("with a part that is gone says so, and once let go of begins again, with what waits to be sent there still kept", async () => {
    const shelf = new MemoryShelf();
    const held = await open(shelf);
    await give(held);
    const store = storeOn(shelf);
    await store.keepWaiting(world.pair.chat, [words("Not sent yet")]);
    await store.place(world.pair.chat).keepMessages(0, []);
    await expect(open(shelf).then((chat) => chat.shown(5))).rejects.toThrow("isn't in this device's store");
    await store.forget(world.pair.chat);
    const again = await open(shelf);
    expect([again.newest.seq, again.log]).toEqual([0, null]);
    expect(storeOn(shelf).waiting(world.pair.chat)).toEqual([words("Not sent yet")]);
    // nothing else of the chat is left behind on the shelf: the owner, the index, the chats' numbers, what waits, and the head begun again
    expect(shelf.values.size).toBe(5);
  });

  test("writes nothing when nothing changed", async () => {
    const shelf = new MemoryShelf();
    const held = await open(shelf);
    await give(held);
    const before = shelf.writes;
    await held.takeLines(world.lines);
    await held.takeNow({ newest: { seq: 0, run: "A".repeat(43) }, log: { n: 0, id: "A".repeat(43) }, gone: false, removals: { n: 0 } });
    expect(shelf.writes).toBe(before);
  });
});
