// One chat on this device beyond what the spec's vectors hold (./vectors.test.ts): what comes late or twice, a key set that isn't here yet, a removal from
// the socket, an answer of another form, an entry only a newer app reads, and lines that move while the chat is held.
import type { ChatLogPage, ChatRow } from "@sylo/protocol/chat";
import { describe, expect, test } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { nothing } from "./bytes.ts";
import type { ChatLines, ChatsCore } from "./chat-log.ts";
import { BadAnswer, ChatLost, type ChatOpener, HeldChat } from "./held-chat.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { asRow, b64u, made, openerOf, World, without } from "./test-world.ts";

describe.skipIf(noPhoneCore)("a chat this device holds", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const none: ChatOpener = { open: async () => ({ ok: false, code: "no_set" }) };
  const entriesOf = (world: World): ChatLogPage["entries"] => world.entries.map(b64u) as unknown as ChatLogPage["entries"];
  const rowsOf = (world: World): ChatRow[] => world.rows.map(asRow);

  /** A device in this world with its store, and the same one started again. */
  function deviceOf(world: World, lines: ChatLines = world.lines) {
    const shelf = new MemoryShelf();
    const open = (known: ChatLines = lines): HeldChat =>
      new HeldChat(core as NonNullable<typeof core>, world.pair, storeOn(shelf).place(world.pair.chat), known);
    // as a start opens it: once what holding it against the lines changed is kept
    const opened = (known: ChatLines = lines): Promise<HeldChat> =>
      HeldChat.open(core as NonNullable<typeof core>, world.pair, storeOn(shelf).place(world.pair.chat), known);
    return { shelf, open, opened, held: open() };
  }

  /** A device that has all of the chat. */
  async function whole(world: World) {
    const device = deviceOf(world);
    await device.held.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await device.held.takeNewer(rowsOf(world), world.opener);
    return device;
  }

  function chat(...said: readonly string[]): World {
    const world = World.open(core as NonNullable<typeof core>);
    for (const [at, words] of said.entries()) {
      world.say(at % 2 === 0 ? world.other : world.me, words);
    }
    return world;
  }

  test("opens the words once the key set comes, and says which epochs it waits for until then", async () => {
    const world = chat("One", "Two");
    world.renew();
    world.say(world.other, "Three");
    const { held, open } = deviceOf(world);
    await held.takeEntries(1, entriesOf(world) as readonly string[], none);
    await held.takeNewer(rowsOf(world), none);
    expect([1, 2, 3].map((seq) => held.shown(seq).as)).toEqual(["later", "later", "later"]);
    expect(held.waitingEpochs).toEqual([1, 2]);
    await held.openAgain(openerOf(core, world.pair.chat, world.secrets.slice(0, 1)));
    expect([1, 2, 3].map((seq) => held.shown(seq).as)).toEqual(["words", "words", "later"]);
    expect(held.waitingEpochs).toEqual([2]);
    const next = open();
    await next.openAgain(world.opener);
    expect([1, 2, 3].map((seq) => next.shown(seq).as)).toEqual(["words", "words", "words"]);
    expect(next.waitingEpochs).toEqual([]);
  });

  test("shows a message no key set of its epoch opens as one it can't check, asks for no set for it, and tries it again with the next", async () => {
    const world = chat("One");
    const { held } = deviceOf(world);
    const shut: ChatOpener = { open: async () => ({ ok: false, code: "shut" }) };
    await held.takeEntries(1, entriesOf(world) as readonly string[], shut);
    await held.takeNewer(rowsOf(world), shut);
    expect(held.shown(1)).toEqual({ as: "unchecked", line: false });
    expect(held.waitingEpochs).toEqual([]);
    await held.openAgain(world.opener);
    expect(held.shown(1).as).toBe("words");
  });

  test("shows no words of a message made for a newer app, and never as one it can't check", async () => {
    const world = chat("One");
    const { held } = deviceOf(world);
    const newer: ChatOpener = { open: async () => ({ ok: false, code: "unknown_critical_extension" }) };
    await held.takeEntries(1, entriesOf(world) as readonly string[], newer);
    await held.takeNewer(rowsOf(world), newer);
    expect(held.shown(1)).toEqual({ as: "unknown" });
  });

  /** `by`'s removal of the message at `seq`, at a number, as the socket gives it. */
  const removalOf = (world: World, by: World["me"], seq: number, n = 1) => {
    const { id } = world.at(seq);
    return { n, seq, id: b64u(id), removal: b64u(world.removal(by, id)) };
  };
  /** The removals of a world after the number `from`, as `/removals` gives them. */
  const removalsOf = (world: World, from = 0) =>
    world.removals.slice(from).map(({ removal, ...rest }) => ({ ...rest, id: b64u(rest.id), removal: b64u(removal) }));
  const nowOf = (world: World) => ({
    newest: { seq: world.newest.seq, run: b64u(world.newest.run) },
    log: { n: world.log.n, id: b64u(world.log.id) },
    gone: false,
    removals: world.removed,
  });
  /** Has a device ask for removals as long as there is something to ask for, and gives the numbers it asked after. */
  const asksOf = async (held: HeldChat, world: World): Promise<number[]> => {
    const asked: number[] = [];
    for (;;) {
      const ask = held.asksRemovals;
      asked.push(ask.after);
      if ((await held.takeRemovals(removalsOf(world, ask.after), ask)) === "taken") {
        return asked;
      }
    }
  };
  const standing = (held: HeldChat): readonly string[] => Array.from({ length: held.newest.seq - held.low + 1 }, (_, at) => held.shown(held.low + at).as);

  test("takes a message away on its sender's word from the socket, and on nobody else's", async () => {
    const world = chat("One", "Two");
    const { held, open } = await whole(world);
    await held.takeRemovals([removalOf(world, world.me, 1)]);
    await held.takeRemovals([{ ...removalOf(world, world.other, 2), seq: 1 }]);
    expect(held.shown(1).as).toBe("words");
    await held.takeRemovals([{ ...removalOf(world, world.other, 1), seq: 9 }]);
    await held.takeRemovals([removalOf(world, world.other, 1)]);
    expect(held.shown(1)).toEqual({ as: "removed" });
    expect(open().shown(1)).toEqual({ as: "removed" });
    expect(open().shown(2).as).toBe("words");
  });

  test("hears of what was taken back while it was away by its number, and asks for no more than it lacks", async () => {
    const world = chat("One", "Two", "Three");
    const { held, open } = await whole(world);
    world.takeBack(world.other, 1);
    expect(await held.takeNow(nowOf(world))).toEqual({ messages: false, log: false, removals: true });
    expect(await asksOf(held, world)).toEqual([0]);
    expect([held.removals, held.shown(1).as]).toEqual([1, "removed"]);
    expect(await held.takeNow(nowOf(world))).toEqual({ messages: false, log: false, removals: false });
    const next = open();
    expect([next.removals, next.shown(1).as]).toEqual([1, "removed"]);
    // the one it got to comes again at its number, and nothing before it does
    world.takeBack(world.me, 2);
    world.takeBack(world.other, 3);
    expect(await next.takeNow(nowOf(world))).toMatchObject({ removals: true });
    expect(await asksOf(next, world)).toEqual([0]);
    expect([next.removals, next.asksRemovals.after, standing(next)]).toEqual([3, 2, ["removed", "removed", "removed"]]);
  });

  test("has the ones between asked for when the socket skips a number, and takes at once what it brought", async () => {
    const world = chat("One", "Two", "Three");
    const { held, open } = await whole(world);
    world.takeBack(world.other, 1);
    world.takeBack(world.other, 3);
    expect(await held.takeRemovals(removalsOf(world, 1))).toBe("hole");
    expect([held.removals, standing(held)]).toEqual([0, ["words", "words", "removed"]]);
    expect(open().removals).toBe(0);
    await asksOf(held, world);
    expect([held.removals, held.shown(1).as]).toEqual([2, "removed"]);
  });

  test("goes on past a number that an answer leaves out, and waits for none", async () => {
    const world = chat("One", "Two", "Three");
    const { held } = await whole(world);
    const [one, , three] = [removalOf(world, world.other, 1, 1), undefined, removalOf(world, world.other, 3, 3)];
    expect(await held.takeRemovals([one, three], held.asksRemovals)).toBe("taken");
    expect([held.removals, standing(held)]).toEqual([3, ["removed", "words", "removed"]]);
  });

  test("a device that reads a chat for the first time begins at the removal its newest page was read at", async () => {
    const world = chat("One", "Two", "Three", "Four");
    world.takeBack(world.other, 1);
    world.takeBack(world.other, 3);
    const { held } = deviceOf(world);
    await held.takeEntries(1, entriesOf(world), world.opener);
    await held.takeNewer(rowsOf(world).slice(1), world.opener, world.removed);
    expect([held.low, held.removals, held.shown(3).as]).toEqual([3, 2, "removed"]);
    expect(await held.takeNow(nowOf(world))).toMatchObject({ removals: false });
    world.takeBack(world.me, 2);
    expect(await asksOf(held, world)).toEqual([1]);
    await held.takeOlder(rowsOf(world).slice(0, 2), world.opener);
    expect([held.removals, standing(held)]).toEqual([3, ["removed", "removed", "removed", "words"]]);
  });

  test.for(["newer", "older"] as const)(
    "keeps a removal that comes before its message, for a page of %s messages that was read earlier, over a restart too",
    async (which) => {
      const world = chat("One", "Two", "Three", "Four");
      const rows = rowsOf(world);
      const [late, first] = which === "newer" ? [rows.slice(2), rows.slice(0, 2)] : [rows.slice(0, 3), rows.slice(2)];
      const seq = which === "newer" ? 3 : 1;
      for (const restarts of [false, true]) {
        const { held, open } = deviceOf(world);
        await held.takeEntries(1, entriesOf(world), world.opener);
        await held.takeNewer(first, world.opener);
        expect(await held.takeRemovals([removalOf(world, world.other, seq)])).toBe("taken");
        const next = restarts ? open() : held;
        expect(next.removals).toBe(1);
        // the page was read before the removal came, so its row still has the words
        expect(which === "newer" ? await next.takeNewer(late, world.opener) : await next.takeOlder(late, world.opener)).toBe("taken");
        expect([next.shown(seq).as, open().shown(seq).as]).toEqual(["removed", "removed"]);
      }
    },
  );

  test("takes an older removal of a slow socket's though its number has passed", async () => {
    const world = chat("One", "Two", "Three");
    const { held, open } = await whole(world);
    // an answer that left the first one out, which only the socket brings
    await held.takeRemovals([removalOf(world, world.other, 3, 2)], held.asksRemovals);
    expect([held.removals, standing(held)]).toEqual([2, ["words", "words", "removed"]]);
    expect(await held.takeRemovals([removalOf(world, world.other, 1, 1)])).toBe("taken");
    expect([held.removals, held.shown(1).as, open().shown(1).as]).toEqual([2, "removed", "removed"]);
  });

  test("begins from the first again when the object was set back, and what was taken back stays so", async () => {
    const back = (...seqs: readonly number[]): World => {
      const world = chat("One", "Two", "Three", "Four", "Five");
      for (const seq of seqs) {
        world.takeBack(seq % 2 === 1 ? world.other : world.me, seq);
      }
      return world;
    };
    // before: 1, 2 and 3 were taken back. The object stands where only 1 was, and other removals have come since
    for (const [seqs, asked] of [
      [[], [0]],
      [[1], [0]],
      [[1, 4, 5], [0]],
      [
        [1, 4, 5, 2],
        [2, 0],
      ],
    ] as const) {
      const { held, open } = await whole(chat("One", "Two", "Three", "Four", "Five"));
      await asksOf(held, back(1, 2, 3));
      const world = back(...seqs);
      expect(await held.takeNow(nowOf(world))).toMatchObject({ removals: seqs.length > 0 });
      expect(await asksOf(held, world)).toEqual(asked);
      expect(held.removals).toBe(seqs.length);
      const gone: ReadonlySet<number> = new Set([1, 2, 3, ...seqs]);
      expect(standing(open())).toEqual([1, 2, 3, 4, 5].map((seq) => (gone.has(seq) ? "removed" : "words")));
    }
  });

  test("counts nothing of an answer that was asked for before it began from the first again", async () => {
    const world = chat("One", "Two", "Three");
    const { held } = await whole(world);
    world.takeBack(world.other, 1);
    world.takeBack(world.me, 2);
    await asksOf(held, world);
    const ask = { after: held.removals };
    await held.takeNow({ ...nowOf(world), removals: { n: 0 } });
    world.takeBack(world.other, 3);
    expect(await held.takeRemovals(removalsOf(world, ask.after), ask)).toBe("hole");
    expect([held.removals, held.shown(3).as]).toEqual([0, "removed"]);
  });

  test("never counts a removal that it neither took nor keeps, at whatever write the app ended", async () => {
    const world = chat("One", "Two", "Three", "Four", "Five");
    const [rows, at] = [rowsOf(world), world.entries.length];
    // a card that isn't in the log yet signs the first two, and the message of the second and of the third isn't here yet
    world.other.nextCard();
    world.takeBack(world.other, 1);
    world.takeBack(world.other, 3);
    world.takeBack(world.me, 4);
    world.takeBack(world.me, 2);
    world.enter(world.other);
    const entries = entriesOf(world) as readonly string[];
    const steps: readonly ((held: HeldChat) => Promise<unknown>)[] = [
      (held) => held.takeEntries(1, entries.slice(0, at), world.opener),
      (held) => held.takeNewer(rows.slice(0, 2), world.opener),
      (held) => held.takeRemovals(removalsOf(world).slice(0, 2), held.asksRemovals),
      (held) => held.takeRemovals(removalsOf(world).slice(2, 3)),
      (held) => held.takeNewer(rows.slice(2, 4), world.opener),
      (held) => held.takeEntries(at + 1, entries.slice(at), world.opener),
      (held) => held.takeRemovals(removalsOf(world).slice(3)),
      (held) => held.takeNewer(rows.slice(4), world.opener),
    ];
    const last = deviceOf(world);
    for (const step of steps) {
      await step(last.held);
    }
    expect(standing(last.held)).toEqual(["removed", "removed", "removed", "removed", "words"]);
    for (let writes = 0; writes < last.shelf.writes; writes += 1) {
      const { held, open, shelf } = deviceOf(world);
      shelf.room = writes;
      for (const step of steps) {
        await step(held);
      }
      shelf.room = Number.POSITIVE_INFINITY;
      const next = open();
      // every page it reads from here on was read before any of them came: only what it kept, or asks for now, can take them away
      await next.takeEntries(next.raw.length + 1, entries.slice(next.raw.length), world.opener);
      await next.takeNewer(rows.slice(next.newest.seq), world.opener);
      await next.openAgain(world.opener);
      await next.takeRemovals(removalsOf(world, next.removals), { after: next.removals });
      expect([writes, ...standing(next)]).toEqual([writes, "removed", "removed", "removed", "removed", "words"]);
    }
  });

  test("takes nothing of a chat that broke, and no removal of another form", async () => {
    const world = chat("One");
    const { held } = await whole(world);
    await expect(held.takeRemovals([{ ...removalOf(world, world.other, 1), removal: "not base64url!" }])).rejects.toThrow(BadAnswer);
    await expect(held.takeRemovals([{ ...removalOf(world, world.other, 1), id: "c2hvcnQ" }])).rejects.toThrow(BadAnswer);
    expect(held.removals).toBe(0);
    await held.takeNow({ ...nowOf(world), log: { n: 1, id: "A".repeat(43) } });
    world.takeBack(world.other, 1);
    expect(await held.takeRemovals(removalsOf(world))).toBe("broken");
    expect([held.removals, held.shown(1).as]).toEqual([0, "words"]);
  });

  test("says at once that the other person's account was deleted, over a restart too", async () => {
    const world = chat("One", "Two");
    const { held, open } = await whole(world);
    await held.takeGone();
    expect([held.gone, open().gone]).toEqual([true, true]);
  });

  test("knows a removal it can't check yet once the card that signed it is in the log", async () => {
    const world = chat("One");
    const at = world.entries.length;
    world.other.nextCard();
    const removal = world.removal(world.other, world.at(1).id);
    world.enter(world.other);
    const { held } = deviceOf(world);
    await held.takeEntries(1, (entriesOf(world) as readonly string[]).slice(0, at), world.opener);
    await held.takeNewer([asRow(without(world.at(1), removal))], world.opener);
    expect(held.shown(1)).toEqual({ as: "missing" });
    await held.takeEntries(at + 1, (entriesOf(world) as readonly string[]).slice(at), world.opener);
    expect(held.shown(1)).toEqual({ as: "removed" });
  });

  test.for(["words", "later"])(
    "takes back a message that stands as %s once the card that signed its removal is in the log, over a restart too",
    async (before) => {
      const world = chat("One", "Two", "Three");
      const at = world.entries.length;
      world.other.nextCard();
      const removal = (seq: number): Uint8Array => world.removal(world.other, world.at(seq).id);
      world.enter(world.other);
      const { held, open } = deviceOf(world);
      await held.takeEntries(1, (entriesOf(world) as readonly string[]).slice(0, at), world.opener);
      await held.takeNewer(rowsOf(world), before === "words" ? world.opener : none);
      await held.takeRemovals([removalOf(world, world.other, 1)]);
      // and one a page brings again, in the envelope's place
      await held.takeNewer([asRow(without(world.at(3), removal(3)))], none);
      const next = open();
      for (const each of [held, next]) {
        expect([1, 2, 3].map((seq) => each.shown(seq).as)).toEqual([before, before, before]);
        await each.takeEntries(at + 1, (entriesOf(world) as readonly string[]).slice(at), none);
        expect([1, 2, 3].map((seq) => each.shown(seq).as)).toEqual(["removed", before, "removed"]);
      }
    },
  );

  test("keeps words that a removal nobody can check asks away, and takes the true one that comes after it, though it is early", async () => {
    const world = chat("One");
    const { held, shelf } = await whole(world);
    await held.takeRemovals([removalOf(world, world.me, 1)]);
    await held.openAgain(world.opener);
    expect(held.shown(1).as).toBe("words");
    const at = world.entries.length;
    world.other.nextCard();
    const row = asRow(without(world.at(1), world.removal(world.other, world.at(1).id)));
    world.enter(world.other);
    await held.takeNewer([row], world.opener);
    const waits = shelf.writes;
    await held.takeNewer([row], world.opener);
    expect([held.shown(1).as, shelf.writes]).toEqual(["words", waits]);
    await held.takeEntries(at + 1, (entriesOf(world) as readonly string[]).slice(at), world.opener);
    expect(held.shown(1).as).toBe("removed");
    // and what the page says again from there on is written no more
    const removed = shelf.writes;
    await held.takeNewer([row], world.opener);
    expect(shelf.writes).toBe(removed);
  });

  test("shows a message that opened just before the app ended, though the chat's own part wasn't written after it", async () => {
    const world = chat("One", "Two");
    const { held, open, opened, shelf } = deviceOf(world);
    await held.takeEntries(1, entriesOf(world) as readonly string[], none);
    await held.takeNewer(rowsOf(world), none);
    // the messages are written, and the disk takes nothing after them
    shelf.room = shelf.writes + 1;
    await held.openAgain(world.opener);
    shelf.room = Number.POSITIVE_INFINITY;
    const next = await opened();
    expect([next.shown(1).as, next.shown(2).as]).toEqual(["words", "words"]);
    expect(next.epoch).toBe(1);
    const settled = shelf.writes;
    expect((await opened()).waitingEpochs).toEqual([]);
    // the head, as at every start, and no message again
    expect(shelf.writes).toBe(settled + 1);
    await next.openAgain(world.opener);
    expect([open().shown(1).as, open().shown(2).as, open().waitingEpochs]).toEqual(["words", "words", []]);
  });

  test("knows an entry it opened a message by, at whatever write the app ended", async () => {
    const world = chat("One");
    const at = world.entries.length;
    world.other.nextCard();
    world.enter(world.other);
    world.say(world.other, "Two");
    const entries = entriesOf(world) as readonly string[];
    for (let writes = 0; writes < 6; writes += 1) {
      const { held, open, shelf } = deviceOf(world);
      await held.takeEntries(1, entries.slice(0, at), world.opener);
      await held.takeNewer(rowsOf(world), world.opener);
      expect(held.shown(2).as).toBe("later");
      shelf.room = shelf.writes + writes;
      await held.takeEntries(at + 1, entries.slice(at), world.opener);
      shelf.room = Number.POSITIVE_INFINITY;
      const next = open();
      expect([next.shown(2).as, next.log?.n]).toEqual(writes < 3 ? ["later", writes < 2 ? at : at + 1] : ["words", at + 1]);
      await next.takeEntries(at + 1, entries.slice(at), world.opener);
      await next.openAgain(world.opener);
      expect([next.shown(1).as, next.shown(2).as]).toEqual(["words", "words"]);
    }
  });

  test("writes no message before the entry that opened it, though the disk refused what says that entry", async () => {
    const world = chat("One");
    const at = world.entries.length;
    world.other.nextCard();
    world.enter(world.other);
    world.say(world.other, "Two");
    const entries = entriesOf(world) as readonly string[];
    // the disk refuses the head that says the new entry, and the app ends at once, or after the next look's first write
    for (const looks of [false, true]) {
      const { held, open, shelf } = deviceOf(world);
      await held.takeEntries(1, entries.slice(0, at), world.opener);
      await held.takeNewer(rowsOf(world), world.opener);
      shelf.refused = shelf.writes + 2;
      shelf.room = shelf.refused + 1;
      await held.takeEntries(at + 1, entries.slice(at), world.opener);
      if (looks) {
        await held.takeLines(world.lines);
      }
      shelf.room = Number.POSITIVE_INFINITY;
      const next = open();
      expect([next.shown(2).as, next.log?.n]).toEqual(["later", looks ? at + 1 : at]);
      await next.takeEntries(at + 1, entries.slice(at), world.opener);
      await next.openAgain(world.opener);
      expect(next.shown(2).as).toBe("words");
    }
  });

  test("names no older message that the disk refused, when an entry comes after it", async () => {
    const world = chat("One", "Two", "Three");
    const at = world.entries.length;
    world.other.nextCard();
    world.enter(world.other);
    const entries = entriesOf(world) as readonly string[];
    const { held, open, shelf } = deviceOf(world);
    await held.takeEntries(1, entries.slice(0, at), world.opener);
    await held.takeNewer(rowsOf(world).slice(1), world.opener);
    shelf.refused = shelf.writes + 1;
    await held.takeOlder(rowsOf(world).slice(0, 2), world.opener);
    // the entry, and the head that says it
    shelf.room = shelf.writes + 2;
    await held.takeEntries(at + 1, entries.slice(at), world.opener);
    shelf.room = Number.POSITIVE_INFINITY;
    const next = open();
    expect([next.low, next.log?.n, next.shown(3).as]).toEqual([3, at + 1, "words"]);
  });

  test("still knows a removal it couldn't check yet, at whatever write the app ended", async () => {
    const world = chat("One");
    const at = world.entries.length;
    world.other.nextCard();
    const removal = world.removal(world.other, world.at(1).id);
    world.enter(world.other);
    const entries = entriesOf(world) as readonly string[];
    for (const writes of [0, 1, 2]) {
      const { held, open, shelf } = deviceOf(world);
      await held.takeEntries(1, entries.slice(0, at), world.opener);
      await held.takeNewer(rowsOf(world), world.opener);
      shelf.room = shelf.writes + writes;
      await held.takeRemovals([{ n: 1, seq: 1, id: b64u(world.at(1).id), removal: b64u(removal) }]);
      shelf.room = Number.POSITIVE_INFINITY;
      const next = open();
      if (writes < 2) {
        // not all of it was written: the page that has the message says it again
        await next.takeNewer([asRow(without(world.at(1), removal))], world.opener);
      }
      await next.takeEntries(at + 1, entries.slice(at), world.opener);
      expect(next.shown(1).as).toBe("removed");
    }
  });

  test("keeps the highest epoch it knew, whoever says a lower one", async () => {
    const world = chat("One");
    const { held, open } = await whole(world);
    expect(held.epoch).toBe(1);
    await held.takeEpoch(4);
    await held.takeEpoch(2);
    expect(held.epoch).toBe(4);
    expect(open().epoch).toBe(4);
  });

  test("takes the same answer twice as once, and says what it lacks of where the chat stands", async () => {
    const world = chat("One", "Two");
    const { held, shelf } = await whole(world);
    const [writes, shown] = [shelf.writes, [held.shown(1), held.shown(2)]];
    expect(await held.takeNewer(rowsOf(world), world.opener)).toBe("taken");
    expect(await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener)).toBe("whole");
    expect(shelf.writes).toBe(writes);
    expect([held.shown(1), held.shown(2)]).toEqual(shown);
    expect(await held.takeNow(nowOf(world))).toEqual({ messages: false, log: false, removals: false });
    world.say(world.other, "Three");
    expect(await held.takeNow(nowOf(world))).toEqual({ messages: true, log: false, removals: false });
    world.other.nextCard();
    world.enter(world.other);
    expect(await held.takeNow(nowOf(world))).toEqual({ messages: true, log: true, removals: false });
    // messages from past the next one: the ones between are read first, and nothing of these is taken
    world.say(world.me, "Four");
    expect(await held.takeNewer([asRow(world.at(4))], world.opener)).toBe("hole");
    expect(held.newest.seq).toBe(2);
  });

  test("refuses an answer of another form, and holds what it held", async () => {
    const world = chat("One", "Two", "Three");
    const { held, open } = await whole(world);
    world.say(world.other, "Four");
    world.say(world.me, "Five");
    const [four, five] = [asRow(world.at(4)), asRow(world.at(5))];
    const bad: readonly (readonly ChatRow[])[] = [
      [{ ...four, from: b64u(made("a stranger")) }],
      [{ ...four, run: "AAAA" }],
      [{ ...four, id: "not base64url!" }],
      [five, four],
      [four, { ...five, seq: 4 }],
    ];
    for (const rows of bad) {
      await expect(held.takeNewer(rows, world.opener)).rejects.toThrow(BadAnswer);
    }
    await expect(held.takeEntries(3, ["not base64url!"], world.opener)).rejects.toThrow(BadAnswer);
    expect([held.newest.seq, held.stand, open().newest.seq]).toEqual([3, "whole", 3]);
    expect(await held.takeNewer([four, five], world.opener)).toBe("taken");
  });

  test("stops at a log entry only a newer app reads, and goes on in a build that reads it", async () => {
    const world = chat("One");
    const { held, shelf } = await whole(world);
    const at = world.entries.length;
    world.other.nextCard();
    world.enter(world.other);
    world.say(world.other, "Two");
    const [entry] = (entriesOf(world) as readonly string[]).slice(at);
    // a build from before that entry: the core refuses its form
    const older: ChatsCore = {
      chatCardGood: (input) => core.chatCardGood(input),
      chatRun: (input) => core.chatRun(input),
      checkChatKeySet: (input) => core.checkChatKeySet(input),
      decodeObject: (type, data) => (b64u(data) === entry ? { ok: false, code: "unknown_critical_extension" } : core.decodeObject(type, data)),
      directChat: (one, two) => core.directChat(one, two),
      verifyChatEntries: (input) => core.verifyChatEntries(input),
      verifyChatRemoval: (input) => core.verifyChatRemoval(input),
    };
    const before = new HeldChat(older, world.pair, storeOn(shelf).place(world.pair.chat), world.lines);
    expect(await before.takeEntries(at + 1, [entry ?? ""], world.opener)).toBe("update");
    expect(before.log?.n).toBe(at);
    await before.takeNewer([asRow(world.at(2))], world.opener);
    expect([before.shown(1).as, before.shown(2).as]).toEqual(["words", "later"]);
    expect(held.stand).toBe("whole");
    const later = new HeldChat(core, world.pair, storeOn(shelf).place(world.pair.chat), world.lines);
    expect(later.stand).toBe("update");
    expect(await later.takeEntries(at + 1, [entry ?? ""], world.opener)).toBe("whole");
    expect([later.shown(1).as, later.shown(2).as]).toEqual(["words", "words"]);
  });

  test("goes by the lines it knows now, though the log didn't move", async () => {
    const world = chat("One");
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other);
    const { held, open } = await whole(world);
    world.other.restate();
    // a pin past the log without the statements between says nothing yet of what comes, and takes nothing back of what was shown
    const ahead = { ...world.lines, pins: [world.other.known(2, false)] };
    expect(await held.takeLines(ahead)).toBe("stale");
    expect(held.shown(1).as).toBe("words");
    world.say(world.other, "Two");
    await held.takeNewer([asRow(world.at(2))], world.opener);
    expect([held.shown(1).as, held.shown(2).as]).toEqual(["words", "later"]);
    expect([open(ahead).stand, open(ahead).shown(1).as, open(ahead).shown(2).as]).toEqual(["stale", "words", "later"]);
    expect(await held.takeLines(world.lines)).toBe("whole");
    expect([held.shown(1).as, held.shown(2).as]).toEqual(["words", "words"]);
  });

  test("takes nothing of a log that ends inside one entry's parts, or that begins past the next entry", async () => {
    const world = chat("One");
    const at = world.entries.length;
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other, { parts: 2 });
    const entries = entriesOf(world) as readonly string[];
    const { held } = deviceOf(world);
    await held.takeEntries(1, entries.slice(0, at), world.opener);
    expect(await held.takeEntries(at + 2, entries.slice(at + 1), world.opener)).toBe("whole");
    expect(held.log?.n).toBe(at);
    expect(await held.takeEntries(at + 1, entries.slice(at, at + 1), world.opener)).toBe("broken");
    expect(held.log?.n).toBe(at);
  });

  test("keeps the log it had when one of the entries that came is broken, whoever's lines they carry", async () => {
    const world = chat("One");
    const at = world.entries.length;
    world.other.nextCard();
    world.enter(world.other);
    const [good = "", other = ""] = [b64u(world.entries[at] ?? nothing()), b64u(world.entries[0] ?? nothing())];
    const { held } = await whole(chat("One"));
    // the next entry is a true one, and the one after it stands in another's place
    expect(await held.takeEntries(at + 1, [good, other], world.opener)).toBe("broken");
    expect([held.log?.n, held.shown(1).as]).toEqual([at, "words"]);
    expect(await held.takeEntries(at + 1, [good], world.opener)).toBe("broken");
  });

  test("waits while the log begins with a line of theirs that isn't the one it knows, and goes on once it knows it", async () => {
    const world = new World(core);
    const linked = world.other.twin("Before");
    world.other.startOver();
    world.enter(world.other);
    world.enter(world.me, { other: world.other.line[0]?.id ?? nothing() });
    const { held } = deviceOf(world, { ...world.lines, pins: [linked.known()] });
    expect(await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener)).toBe("waits");
    expect(held.log?.n).toBe(2);
    expect(await held.takeLines(world.lines)).toBe("whole");
  });

  test("waits when an entry begins a line of theirs that had ended before the chat began", async () => {
    const world = new World(core);
    const before = world.other.twin("Before");
    world.other.startOver();
    const lines = { ...world.lines, pins: [before.known(), world.other.known()] };
    world.enter(world.me, { other: world.other.line[0]?.id ?? nothing() });
    world.enter(world.other);
    const { held } = deviceOf(world, lines);
    expect(await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener)).toBe("whole");
    before.nextCard();
    before.nextCard();
    world.enter(before);
    expect(await held.takeEntries(3, (entriesOf(world) as readonly string[]).slice(2), world.opener)).toBe("waits");
    expect(held.log?.n).toBe(2);
  });

  // Where the backend held no line, the person's line starts over before the next card is made (crypto objects spec, rule 357; the chats spec, rule 18). A
  // device that looks in that moment, the home computer say, is served the card from before with the new line: a log that has that card refuses it with
  // the new line, and one that doesn't takes it, as it would any newer card of the same identity, and takes the next card after it on the same line.
  test("a line started over with the card from before: refused by a log that has that card, taken by one that doesn't, and the next card after it", async () => {
    const verify = (world: World) => core.verifyChatEntries({ chat: world.pair.chat, entries: [...world.entries], from: null, first: [] });
    const has = chat("One", "Two");
    const at = has.entries.length;
    const first = (await whole(has)).held;
    has.me.lineOver();
    has.enter(has.me);
    expect(verify(has)).toMatchObject({ ok: false, code: "entry_broken" });
    expect(await first.takeEntries(at + 1, (entriesOf(has) as readonly string[]).slice(at), has.opener)).not.toBe("whole");
    expect(first.log?.n).toBe(at);

    const lacks = chat("One", "Two");
    const was = lacks.me.known();
    // the card from before: made after this chat last got one of the person's, and put in their other chats only
    lacks.me.nextCard();
    lacks.me.lineOver();
    lacks.enter(lacks.me);
    const known = { ...lacks.lines, own: [was, lacks.me.known()] };
    expect(verify(lacks)).toMatchObject({ ok: true });
    const { held } = deviceOf(lacks, known);
    expect(await held.takeEntries(1, entriesOf(lacks) as readonly string[], lacks.opener)).toBe("whole");
    await held.takeNewer(rowsOf(lacks), lacks.opener);
    // then the next card, which the phone that started the line over makes, on the same line, and a message under it
    lacks.me.nextCard();
    lacks.enter(lacks.me);
    lacks.say(lacks.me, "Three");
    expect(await held.takeEntries(at + 2, (entriesOf(lacks) as readonly string[]).slice(at + 1), lacks.opener)).toBe("whole");
    await held.takeNewer(rowsOf(lacks).slice(2), lacks.opener);
    expect([1, 2, 3].map((seq) => held.shown(seq).as)).toEqual(["words", "words", "words"]);
    expect(held.log?.n).toBe(at + 2);
  });

  test("goes by the line its own person's entry tells only while that entry is of the identity they have now", async () => {
    const world = chat("One");
    const told = { ...world.lines, pins: [] };
    world.me.lockOut();
    const now = { ...world.lines, pins: [] };
    const first = async (lines: ChatLines): Promise<unknown> => {
      const { held } = deviceOf(world, lines);
      await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
      await held.takeNewer(rowsOf(world), world.opener);
      return held.shown(1);
    };
    expect(await first(told)).toMatchObject({ as: "words" });
    expect(await first(now)).toEqual({ as: "unchecked", line: true });
    // and once the new identity's own entry is in, a device that hasn't heard of the lock-out is the one that can't go by it
    world.enter(world.me, { other: world.other.line[0]?.id ?? nothing() });
    expect(await first(now)).toMatchObject({ as: "words" });
    expect(await first(told)).toEqual({ as: "unchecked", line: true });
  });

  test("breaks with a server that says another message stands where one it holds does, from either end", async () => {
    const [world, else_] = [chat("One", "Two", "Three"), chat("One", "Else", "Three")];
    const { held } = await whole(world);
    else_.say(else_.me, "Four");
    expect(await held.takeNewer([asRow(else_.at(3))], world.opener)).toBe("broken");
    expect([held.stand, held.shown(3).as]).toEqual(["broken", "words"]);
    const { held: part, open } = deviceOf(world);
    await part.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await part.takeNewer(rowsOf(world).slice(2), world.opener);
    expect(part.low).toBe(4);
    const { held: older } = deviceOf(world);
    await older.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await older.takeNewer(rowsOf(world).slice(1), world.opener);
    expect(older.low).toBe(3);
    expect(await older.takeOlder(rowsOf(else_).slice(0, 2), world.opener)).toBe("broken");
    expect(open().stand).toBe("whole");
  });

  test("says a deleted account's messages went with it, and that one of the person's own is missing", async () => {
    const world = chat("One", "Two");
    const { held } = deviceOf(world);
    await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await held.takeNewer([asRow(without(world.at(1))), asRow(without(world.at(2)))], world.opener);
    await held.takeNow({ newest: { seq: 2, run: b64u(world.newest.run) }, log: { n: world.log.n, id: b64u(world.log.id) }, gone: true, removals: { n: 0 } });
    expect([held.shown(1).as, held.shown(2).as]).toEqual(["gone", "missing"]);
    await held.takeNow({ newest: { seq: 2, run: b64u(world.newest.run) }, log: { n: world.log.n, id: b64u(world.log.id) }, gone: false, removals: { n: 0 } });
    expect(held.gone).toBe(true);
  });

  test("says nothing of a gap while the message before can't be opened yet", async () => {
    const world = chat("One");
    world.renew();
    world.say(world.other, "Three", { prev: made("a message nobody has") });
    const { held } = deviceOf(world);
    const late = openerOf(core, world.pair.chat, world.secrets.slice(1));
    await held.takeEntries(1, entriesOf(world) as readonly string[], late);
    await held.takeNewer(rowsOf(world), late);
    expect(held.shown(1).as).toBe("later");
    expect(held.shown(2)).toMatchObject({ as: "words", gap: false });
    await held.openAgain(world.opener);
    expect(held.shown(2)).toMatchObject({ as: "words", gap: true });
  });

  test("waits for the messages up to a card's cut for that person's messages alone, and not for a line nobody vouched for", async () => {
    const world = chat("One", "Two", "Three");
    world.me.nextCard();
    world.enter(world.me);
    const { held } = deviceOf(world);
    await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await held.takeNewer(rowsOf(world).slice(0, 2), world.opener);
    expect([held.shown(1).as, held.shown(2).as]).toEqual(["words", "later"]);

    const strangers = new World(core);
    strangers.enter(strangers.me);
    strangers.enter(strangers.other);
    strangers.renew();
    strangers.say(strangers.other, "One");
    strangers.say(strangers.other, "Two");
    strangers.other.nextCard();
    strangers.enter(strangers.other);
    const { held: unlinked } = deviceOf(strangers, { ...strangers.lines, pins: [] });
    await unlinked.takeEntries(1, entriesOf(strangers) as readonly string[], strangers.opener);
    await unlinked.takeNewer(rowsOf(strangers).slice(0, 1), strangers.opener);
    expect(unlinked.shown(1)).toEqual({ as: "unchecked", line: true });
  });

  test("lays a message past its card's end to the message, though its card stands past what this device heard of the line", async () => {
    const world = chat("One");
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other);
    const thief = world.other.twin("Thief");
    world.other.nextCard();
    world.enter(world.other);
    world.take(world.message(thief, "Two"), true);
    const { held } = deviceOf(world, { ...world.lines, pins: [world.other.known(0)] });
    await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await held.takeNewer(rowsOf(world), world.opener);
    expect([1, 2].map((seq) => held.shown(seq))).toMatchObject([{ as: "words" }, { as: "unchecked", line: false }]);
  });

  test("takes one thing at a time, in the order given, while the core opens a message later; meanwhile it reads as it stood", async () => {
    const world = chat("One", "Two");
    world.say(world.other, "Three");
    const { held, open } = deviceOf(world);
    await held.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    // the core answers each open only when the test lets it, as a browser's key page answers by `postMessage`
    const waits: (() => void)[] = [];
    const later: ChatOpener = {
      open: (message) =>
        new Promise((resolve) => {
          waits.push(() => resolve(world.opener.open(message)));
        }),
    };
    const rows = rowsOf(world);
    const first = held.takeNewer(rows.slice(0, 2), later);
    const second = held.takeNewer(rows.slice(2), world.opener);
    const removal = held.takeRemovals([removalOf(world, world.other, 1)]);
    await Promise.resolve();
    // nothing of the first page is in yet, so nothing after it is either: the chain is walked by one take at a time
    expect([held.newest.seq, held.removals]).toEqual([0, 0]);
    for (let turns = 0; turns < 50; turns += 1) {
      waits.shift()?.();
      await Promise.resolve();
    }
    expect([await first, await second, await removal]).toEqual(["taken", "taken", "taken"]);
    expect([held.newest.seq, held.removals, standing(held)]).toEqual([3, 1, ["removed", "words", "words"]]);
    expect(standing(open())).toEqual(["removed", "words", "words"]);
  });

  test("says a chat whose stored part is gone is lost, before anything is said of it", async () => {
    const world = chat("One", "Two");
    const { shelf, open } = await whole(world);
    const store = storeOn(shelf);
    const entries = store.place(world.pair.chat).entries();
    await store.place(world.pair.chat).addEntries(0, entries.slice(0, 1));
    expect(() => open()).toThrow(ChatLost);
    await store.place(world.pair.chat).addEntries(0, entries);
    expect(open().shown(1).as).toBe("words");
    await store.place(world.pair.chat).keepMessages(0, []);
    expect(() => open()).toThrow(ChatLost);
    await store.forget(world.pair.chat);
    const again = open();
    expect([again.newest, again.stand]).toEqual([{ seq: 0, run: nothing() }, "whole"]);
    await again.takeEntries(1, entriesOf(world) as readonly string[], world.opener);
    await again.takeNewer(rowsOf(world), world.opener);
    expect([again.shown(1).as, again.shown(2).as]).toEqual(["words", "words"]);
  });
});
