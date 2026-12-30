// What a report from a chat may carry (./reported.ts; the chats spec, rule 35; the backend API spec, rule 240), from a chat this device holds whole: the reported
// message of the other person's and up to 20 before it, both people's, with the cards that signed them; only what shows with its words here and is held signed.
// A message taken back, one that came while the two weren't linked, one an older build opened, and one of the person's own as the reported one are never in it.
import { describe, expect, test } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import type { ChatOpener } from "./held-chat.ts";
import { HeldChat } from "./held-chat.ts";
import { reportedOf } from "./reported.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { asRow, b64u, World } from "./test-world.ts";

/** What the core gives beside an opened message on a phone, here a stand-in that names the message: the engine only keeps it and hands it on. */
const signedOf = (id: Uint8Array): Uint8Array => new TextEncoder().encode(`signed ${b64u(id)}`);

/** An opener that gives the signed message as a phone's core does; `older` opens these ids as a build before this one did, keeping none. */
function signing(opener: ChatOpener, older: ReadonlySet<string> = new Set()): ChatOpener {
  return {
    open: async (message) => {
      const opened = await opener.open(message);
      return opened.ok && !older.has(b64u(message.id)) ? { ...opened, signed: signedOf(message.id) } : opened;
    },
  };
}

describe.skipIf(noPhoneCore)("a report's messages from a chat", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }

  /** A chat of `count` messages, the other person's at odd numbers and the person's own at even ones, held whole by a device. */
  async function held(count: number, change: (world: World) => void = () => undefined, older: ReadonlySet<number> = new Set()) {
    const world = World.open(core as NonNullable<typeof core>);
    for (let seq = 1; seq <= count; seq += 1) {
      world.say(seq % 2 === 1 ? world.other : world.me, `message ${seq}`);
    }
    change(world);
    const ids = new Set([...older].map((seq) => b64u(world.at(seq).id)));
    const device = new HeldChat(core as NonNullable<typeof core>, world.pair, storeOn(new MemoryShelf()).place(world.pair.chat), world.lines);
    const opener = signing(world.opener, ids);
    await device.takeEntries(1, world.entries.map(b64u), opener);
    await device.takeNewer(world.rows.map(asRow), opener);
    return { world, device };
  }

  const words = (report: ReturnType<typeof reportedOf>) => report?.messages.map((message) => message.words);

  test("carries the message held and the 20 before it, oldest first, both people's, each signed, with the two cards that signed them", async () => {
    const { world, device } = await held(30);
    const report = reportedOf(device, [], 27);
    expect(report?.name).toBe(world.pair.chat);
    expect(words(report)).toEqual(Array.from({ length: 21 }, (_, index) => `message ${index + 7}`));
    expect(report?.messages.map((message) => message.seq)).toEqual(Array.from({ length: 21 }, (_, index) => index + 7));
    expect(report?.messages.at(-1)).toMatchObject({ seq: 27, mine: false, signed: signedOf(world.at(27).id) });
    expect(report?.messages.filter((message) => message.mine)).toHaveLength(10);
    expect(report?.cards).toHaveLength(2);
    expect(report?.short).toBe(false);
  });

  test("carries what there is near the chat's start, and isn't short for it", async () => {
    const { device } = await held(5);
    expect(words(reportedOf(device, [], 3))).toEqual(["message 1", "message 2", "message 3"]);
    expect(reportedOf(device, [], 3)?.short).toBe(false);
    expect(reportedOf(device, [], 3)?.cards).toHaveLength(2);
    expect(reportedOf(device, [], 1)?.cards).toHaveLength(1);
  });

  test("is of the other person's messages alone: one of the person's own, a number past the chat and one before it carry nothing", async () => {
    const { device } = await held(6);
    expect(reportedOf(device, [], 4)).toBeUndefined();
    expect(reportedOf(device, [], 7)).toBeUndefined();
    expect(reportedOf(device, [], 0)).toBeUndefined();
  });

  test("with no message held is of the person, from their newest message", async () => {
    const { device } = await held(6);
    expect(reportedOf(device, [])?.messages.at(-1)?.words).toBe("message 5");
    expect(reportedOf((await held(1)).device, [])?.messages.map((message) => message.seq)).toEqual([1]);
  });

  test("leaves out a message taken back, and says some were left out; one taken back is never reported", async () => {
    const { device } = await held(25, (world) => {
      world.takeBack(world.other, 21);
      world.takeBack(world.me, 22);
      world.takeBack(world.other, 25);
    });
    // the 20 before are found past the two taken back, so none of the 20 is missing
    const report = reportedOf(device, [], 23);
    expect(report?.messages.map((message) => message.seq)).toEqual([...Array.from({ length: 20 }, (_, index) => index + 1), 23]);
    expect(report?.short).toBe(false);
    expect(reportedOf(device, [], 25)).toBeUndefined();
    // the newest of theirs that still shows its words is the one a report of the person begins from
    expect(reportedOf(device, [])?.messages.at(-1)?.seq).toBe(23);
    const near = await held(6, (world) => world.takeBack(world.other, 3));
    expect(reportedOf(near.device, [], 5)).toMatchObject({ short: true });
    expect(reportedOf(near.device, [], 5)?.messages.map((message) => message.seq)).toEqual([1, 2, 4, 5]);
  });

  test("leaves out what came while the two weren't linked, which this phone never shows", async () => {
    const { device } = await held(9);
    const report = reportedOf(device, [[2, 6]], 9);
    expect(report?.messages.map((message) => message.seq)).toEqual([1, 2, 7, 8, 9]);
    expect(report?.short).toBe(true);
    expect(reportedOf(device, [[2, 6]], 5)).toBeUndefined();
  });

  test("leaves out a message an older build opened, which holds no signed copy, and can't report one", async () => {
    const { device } = await held(7, undefined, new Set([3, 7]));
    expect(reportedOf(device, [], 5)?.messages.map((message) => message.seq)).toEqual([1, 2, 4, 5]);
    expect(reportedOf(device, [], 7)).toBeUndefined();
    expect(reportedOf(device, [])?.messages.at(-1)?.seq).toBe(5);
  });

  test("keeps the signed copy in the store with the words, so a device started again still has it", async () => {
    const world = World.open(core);
    world.say(world.other, "kept");
    const shelf = new MemoryShelf();
    const first = new HeldChat(core, world.pair, storeOn(shelf).place(world.pair.chat), world.lines);
    await first.takeEntries(1, world.entries.map(b64u), signing(world.opener));
    await first.takeNewer(world.rows.map(asRow), signing(world.opener));
    const again = new HeldChat(core, world.pair, storeOn(shelf).place(world.pair.chat), world.lines);
    expect(reportedOf(again, [], 1)?.messages[0]?.signed).toEqual(signedOf(world.at(1).id));
  });
});
