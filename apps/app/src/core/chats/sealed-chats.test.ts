// The chats' store over a seal that answers by promise (./sealed-chats.ts), as a browser's key page answers: what is written reads back at once, goes to the
// shelf in the order it was written, says once it is there whether it was kept, and nothing reaches the shelf once the store is closed. It lies on the shelf in
// the sealed cache's own form, so a store a build before this one kept opens as it was.
import { describe, expect, test } from "vitest";
import { type CacheSealer, SealedCache } from "../cache/sealed-cache.ts";
import { type ChatsSealer, SealedChats } from "./sealed-chats.ts";
import { MemoryShelf } from "./test-store.ts";

const OWNER = "an account.a device";
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
const isAny = (value: unknown): value is unknown => value !== undefined;

/** A seal that answers only when the test lets it: each seal waits in `held`, in the order it was asked, until `give` lets the first one go. */
function heldSealer(): ChatsSealer & { readonly held: (() => void)[]; give(): void; giveAll(): Promise<void> } {
  const held: (() => void)[] = [];
  return {
    owner: OWNER,
    held,
    seal: (_slot, plaintext) =>
      new Promise((resolve) => {
        held.push(() => resolve(plaintext.slice()));
      }),
    open: async (_slot, envelope) => envelope.slice(),
    give() {
      held.shift()?.();
    },
    async giveAll() {
      for (let turns = 0; turns < 100; turns += 1) {
        held.shift()?.();
        await Promise.resolve();
      }
    },
  };
}

/** Lets every turn that waits on a settled promise go. */
const flush = async (): Promise<void> => {
  for (let turns = 0; turns < 50; turns += 1) {
    await Promise.resolve();
  }
};

const plain: ChatsSealer = { owner: OWNER, seal: async (_slot, plaintext) => plaintext.slice(), open: async (_slot, envelope) => envelope.slice() };

describe("the chats' store over a seal that answers later", () => {
  test("reads back a write at once, and has it on the shelf once the seal answered", async () => {
    const shelf = new MemoryShelf();
    const sealer = heldSealer();
    const store = await SealedChats.open(shelf, sealer);
    const kept = store.writeJson("list", json({ rows: 1 }));
    expect(store.read("list", isAny)).toEqual({ rows: 1 });
    expect(shelf.writes).toBe(0);
    await sealer.giveAll();
    expect(await kept).toBe(true);
    expect((await SealedChats.open(shelf, plain)).read("list", isAny)).toEqual({ rows: 1 });
  });

  test("puts writes on the shelf one after another, in the order they were made", async () => {
    const shelf = new MemoryShelf();
    const sealer = heldSealer();
    const store = await SealedChats.open(shelf, sealer);
    const first = store.writeJson("list", json("first"));
    const second = store.writeJson("list", json("second"));
    await flush();
    // only the first write asked for a seal: the second waits for it to end
    expect(sealer.held).toHaveLength(1);
    await sealer.giveAll();
    expect([await first, await second]).toEqual([true, true]);
    expect((await SealedChats.open(shelf, plain)).read("list", isAny)).toBe("second");
  });

  test("one the shelf refuses is gone again, and what was there reads again, unless a later write took its place", async () => {
    const shelf = new MemoryShelf();
    const store = await SealedChats.open(shelf, plain);
    expect(await store.writeJson("reads", json("kept"))).toBe(true);
    shelf.refused = shelf.writes + 1;
    const refused = store.writeJson("reads", json("refused"));
    expect(store.read("reads", isAny)).toBe("refused");
    expect(await refused).toBe(false);
    expect(store.read("reads", isAny)).toBe("kept");
    // a later write taken meanwhile stays, and the shelf has it
    shelf.refused = shelf.writes + 1;
    const lost = store.writeJson("reads", json("lost"));
    const later = store.writeJson("reads", json("later"));
    expect([await lost, await later]).toEqual([false, true]);
    expect(store.read("reads", isAny)).toBe("later");
    expect((await SealedChats.open(shelf, plain)).read("reads", isAny)).toBe("later");
  });

  test("once closed takes nothing more and reads as empty, and still writes what it took, which a store opened after it reads", async () => {
    const shelf = new MemoryShelf();
    const sealer = heldSealer();
    const store = await SealedChats.open(shelf, sealer);
    const kept = store.writeJson("list", json("taken"));
    store.close();
    expect([store.read("list", isAny), await store.writeJson("reads", json("after"))]).toEqual([undefined, false]);
    await sealer.giveAll();
    await store.settled();
    expect(await kept).toBe(true);
    expect((await SealedChats.open(shelf, plain)).read("list", isAny)).toBe("taken");
  });

  test("writes nothing on the shelf once discarded, though a seal it asked for answers after", async () => {
    const shelf = new MemoryShelf();
    const sealer = heldSealer();
    const store = await SealedChats.open(shelf, sealer);
    const kept = store.writeJson("list", json("before the wipe"));
    const dropped = store.drop("list");
    store.discard();
    shelf.clear();
    await sealer.giveAll();
    await dropped;
    expect(await kept).toBe(false);
    expect(shelf.values.size).toBe(0);
    expect(await store.writeJson("list", json("after"))).toBe(false);
    expect(store.read("list", isAny)).toBeUndefined();
  });

  test("lies on the shelf as the sealed cache lies there: either opens what the other kept", async () => {
    const cacheSealer: CacheSealer = { owner: OWNER, seal: (_slot, plaintext) => plaintext.slice(), open: (_slot, envelope) => envelope.slice() };
    const limits = { total: Number.POSITIVE_INFINITY, slot: Number.POSITIVE_INFINITY };
    const before = new MemoryShelf();
    const cache = new SealedCache(before, cacheSealer, limits);
    cache.writeJson("chats", json({ form: 1, chat: null, value: ["d.one"] }));
    cache.writeJson("waiting:0", json({ form: 1, chat: "d.one", value: [] }));
    const opened = await SealedChats.open(before, plain);
    expect([opened.read("chats", isAny), opened.read("waiting:0", isAny), opened.slotsOf("waiting")]).toEqual([
      { form: 1, chat: null, value: ["d.one"] },
      { form: 1, chat: "d.one", value: [] },
      ["waiting:0"],
    ]);
    const after = new MemoryShelf();
    const store = await SealedChats.open(after, plain);
    expect(await store.writeJson("reads", json({ form: 1, chat: null, value: {} }))).toBe(true);
    expect(new SealedCache(after, cacheSealer, limits).read("reads", isAny)).toEqual({ form: 1, chat: null, value: {} });
  });

  test("clears a shelf whose index doesn't open only once the open is settled", async () => {
    const shelf = new MemoryShelf();
    const store = await SealedChats.open(shelf, plain);
    await store.writeJson("list", json("kept"));
    const lost: ChatsSealer = { ...plain, open: async (slot, envelope) => (slot === "#index" ? new TextEncoder().encode("not an index") : envelope.slice()) };
    const again = await SealedChats.open(shelf, lost);
    expect([again.slotsOf("list"), shelf.values.size]).toEqual([[], 3]);
    again.settle();
    expect([...shelf.values.keys()]).toEqual(["owner"]);
  });

  test("lets go of a slot that doesn't open when it opens, and of nothing else", async () => {
    const shelf = new MemoryShelf();
    const store = await SealedChats.open(shelf, plain);
    await store.writeJson("list", json("good"));
    await store.writeJson("reads", json("damaged"));
    const damaged: ChatsSealer = { ...plain, open: async (slot, envelope) => (slot === "reads" ? undefined : envelope.slice()) };
    const again = await SealedChats.open(shelf, damaged);
    expect([again.read("list", isAny), again.read("reads", isAny)]).toEqual(["good", undefined]);
    // nothing of it is let go of on the shelf before the open is settled: a wipe or another open may have come meanwhile
    await flush();
    expect((await SealedChats.open(shelf, plain)).slotsOf("reads")).toEqual(["reads"]);
    again.settle();
    await flush();
    expect((await SealedChats.open(shelf, plain)).slotsOf("reads")).toEqual([]);
  });
});
