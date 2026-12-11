// The chats list your Sylo keeps (client protocol, rules 1105 to 1107), in the sealed store and the plain one: the backfill writes an entry for every
// side thread from its messages and marks, with `made` from its first message, once; later runs follow the messages stored since; entries page
// newest first; an erasure takes its entry; and in the sealed store each entry is sealed, nothing changes without keys, and a backfill record that
// doesn't open is done again without harm.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type ChatEntryStore, type ChatRow, chatsOf } from "./chat-entries.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { CountingSealer } from "./test-sealer.ts";

/** An account's object, which keeps the sealed store's tables, or a dev user's, which keeps the plain store's. */
function anyAccountStorage(plain = false): DurableObjectStub<import("./sylo.ts").Sylo> {
  const random = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
  return syloStub(env, plain ? `chats-${random.slice(0, 12)}` : `${random}.main`);
}

type Kept = SealedStore | PlainStore;

/** `count` side threads, each with two of the person's messages: thread n's at n * 10 + 1000 and n * 10 + 1005, the main chat's messages between. */
async function sideThreads(store: Kept, count: number): Promise<void> {
  for (let n = 1; n <= count; n++) {
    await store.transcript.record({ from: "person", text: `Side ${n}`, clientMessageId: `side-${n}-a`, thread: `side-${n}` }, n * 10 + 1000);
    await store.transcript.record({ from: "person", text: `Main ${n}`, clientMessageId: `main-${n}` }, n * 10 + 1002);
    await store.transcript.record({ from: "person", text: `Side ${n} again`, clientMessageId: `side-${n}-b`, thread: `side-${n}` }, n * 10 + 1005);
  }
}

/** Every entry, paged as a device would: 500 first, then pages of 200 after the oldest held. */
function everyEntry(chats: ChatEntryStore): ChatRow[] {
  const first = chats.page(500);
  const all = [...first.rows];
  let more = first.more;
  while (more) {
    const oldest = all.at(-1) as ChatRow;
    const next = chats.page(200, { last: oldest.last, id: oldest.id });
    all.push(...next.rows);
    more = next.more;
  }
  return all;
}

function describeEntries(name: string, open: (storage: DurableObjectStorage) => Kept): void {
  const anyStorage = (): DurableObjectStub<import("./sylo.ts").Sylo> => anyAccountStorage(name === "PlainStore");
  describe(`${name}: the chats list`, () => {
    it("is backfilled once from 600 existing side threads, every one listed with its start time, newest first, the rest by page", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        await sideThreads(store, 600);
        expect(store.chats.done()).toBe(false);
        expect(store.chats.page(500).rows).toEqual([]);
        expect(store.chats.catchUp(5_000_000)).toBe(600);
        expect(store.chats.done()).toBe(true);
        const first = store.chats.page(500);
        expect(first.rows).toHaveLength(500);
        expect(first.more).toBe(true);
        expect(first.rows[0]).toEqual({ kind: "side", id: "side-600", made: 7000, last: 7005, at: 5_000_000 });
        const all = everyEntry(store.chats);
        expect(all).toHaveLength(600);
        expect(new Set(all.map((row) => row.id)).size).toBe(600);
        all.forEach((row, index) => {
          const n = 600 - index;
          expect(row).toEqual({ kind: "side", id: `side-${n}`, made: n * 10 + 1000, last: n * 10 + 1005, at: 5_000_000 });
        });
        // Once: nothing new was stored, so nothing is written again.
        expect(store.chats.catchUp(6_000_000)).toBe(0);
        expect(store.chats.page(1).rows[0]?.at).toBe(5_000_000);
      });
    });

    it("follows the messages stored since: a new thread's entry begins at its first message, and a newer message moves `last` alone", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        await sideThreads(store, 2);
        store.chats.catchUp(10_000);
        await store.transcript.record({ from: "person", text: "Back again", clientMessageId: "again", thread: "side-1" }, 20_000);
        await store.transcript.record({ from: "person", text: "Something new", clientMessageId: "new-a", thread: "side-new" }, 20_010);
        await store.transcript.record({ from: "person", text: "More of it", clientMessageId: "new-b", thread: "side-new" }, 20_020);
        expect(store.chats.catchUp(30_000)).toBe(2);
        expect(store.chats.page(10).rows).toEqual([
          { kind: "side", id: "side-new", made: 20_010, last: 20_020, at: 30_000 },
          { kind: "side", id: "side-1", made: 1010, last: 20_000, at: 30_000 },
          { kind: "side", id: "side-2", made: 1020, last: 1025, at: 10_000 },
        ]);
      });
    });

    it("gives a thread with a mark and no message an entry at its mark, in the backfill and after it, and keeps the title, pin and archive beside it", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        await sideThreads(store, 1);
        await store.sideThreads.set({ thread: "side-1", at: 1500, title: "Lisbon trip", pinned: true });
        await store.sideThreads.set({ thread: "side-marked", at: 1200, archived: true });
        store.chats.catchUp(9000);
        const rows = store.chats.page(10).rows;
        expect(rows).toEqual([
          { kind: "side", id: "side-marked", made: 1200, last: 1200, at: 9000 },
          { kind: "side", id: "side-1", made: 1010, last: 1015, at: 9000 },
        ]);
        expect(await chatsOf(rows, store.sideThreads)).toEqual([
          { kind: "side", id: "side-marked", made: 1200, last: 1200, at: 9000, pinned: false, archived: true },
          { kind: "side", id: "side-1", made: 1010, last: 1015, at: 9000, title: "Lisbon trip", pinned: true, archived: false },
        ]);
        expect(store.chats.mark("side-later", 9500, 9600)).toBe(true);
        expect(store.chats.mark("side-later", 9700, 9800)).toBe(false);
        expect(store.chats.get("side", "side-later")).toEqual({ kind: "side", id: "side-later", made: 9500, last: 9500, at: 9600 });
      });
    });

    it("takes a thread's entry with its erasure, and a thread written in again starts an entry of its own", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        await sideThreads(store, 2);
        store.chats.catchUp(9000);
        await store.transcript.erase("side-1", 9100);
        expect(store.chats.get("side", "side-1")).toBeUndefined();
        expect(store.chats.page(10).rows.map((row) => row.id)).toEqual(["side-2"]);
        await store.transcript.record({ from: "person", text: "Starting over", clientMessageId: "over", thread: "side-1" }, 9200);
        store.chats.catchUp(9300);
        expect(store.chats.get("side", "side-1")).toEqual({ kind: "side", id: "side-1", made: 9200, last: 9200, at: 9300 });
      });
    });

    it("fits a thread's entry to the messages left when one is deleted, to its mark when none is, and drops it where it has neither", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        await sideThreads(store, 2);
        await store.sideThreads.set({ thread: "side-2", at: 1500, title: "Named" });
        store.chats.catchUp(9000);
        const seqs = (thread: string): number[] =>
          state.storage.sql
            .exec("SELECT seq FROM transcript WHERE thread = ? ORDER BY seq", thread)
            .toArray()
            .map((row) => Number(row.seq));
        const [firstOfOne, lastOfOne] = seqs("side-1");
        await store.transcript.deleteMessage(firstOfOne as number, 9100);
        expect(store.chats.get("side", "side-1")).toEqual({ kind: "side", id: "side-1", made: 1015, last: 1015, at: 9100 });
        await store.transcript.deleteMessage(lastOfOne as number, 9200);
        expect(store.chats.get("side", "side-1")).toBeUndefined();
        for (const seq of seqs("side-2")) {
          await store.transcript.deleteMessage(seq, 9300);
        }
        expect(store.chats.get("side", "side-2")).toEqual({ kind: "side", id: "side-2", made: 1500, last: 1500, at: 9300 });
        // The deleted messages' times are nowhere beside the threads' ids.
        expect(state.storage.sql.exec("SELECT made, last FROM chats").toArray()).toEqual([{ made: 1500, last: 1500 }]);
      });
    });

    it("gives a thread whose messages the entries haven't read yet an entry from its first message, not its mark", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        store.chats.catchUp(1000);
        await store.transcript.record({ from: "person", text: "First", clientMessageId: "x-a", thread: "side-x" }, 2000);
        await store.transcript.record({ from: "person", text: "Second", clientMessageId: "x-b", thread: "side-x" }, 2100);
        expect(store.chats.mark("side-x", 2500, 2600)).toBe(true);
        expect(store.chats.get("side", "side-x")).toEqual({ kind: "side", id: "side-x", made: 2000, last: 2100, at: 2600 });
        expect(store.chats.catchUp(2700)).toBe(0);
      });
    });

    it("pages by `last` then id, so entries with the same `last` are each listed once", async () => {
      await runInDurableObject(anyStorage(), async (_instance, state) => {
        const store = open(state.storage);
        for (const id of ["a", "b", "c", "d", "e"]) {
          await store.transcript.record({ from: "person", text: id, clientMessageId: id, thread: `side-${id}` }, 5000);
        }
        store.chats.catchUp(6000);
        const first = store.chats.page(2);
        expect(first.rows.map((row) => row.id)).toEqual(["side-e", "side-d"]);
        const second = store.chats.page(2, { last: 5000, id: "side-d" });
        expect(second.rows.map((row) => row.id)).toEqual(["side-c", "side-b"]);
        expect(store.chats.page(2, { last: 5000, id: "side-b" })).toEqual({ rows: [expect.objectContaining({ id: "side-a" })], more: false });
      });
    });
  });
}

describeEntries("SealedStore", (storage) => new SealedStore(storage, new CountingSealer()));
describeEntries("PlainStore", (storage) => new PlainStore(storage, "local"));

const anyStorage = (): DurableObjectStub<import("./sylo.ts").Sylo> => anyAccountStorage();

describe("SealedStore: the chats list's sealing", () => {
  it("seals each entry and the backfill's record under conversation, never in the outbox, and writes nothing without keys", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      await sideThreads(store, 3);
      const outbox = state.storage.sql.exec("SELECT count(*) AS n FROM outbox").one().n;
      sealer.lock();
      expect(() => store.chats.catchUp(9000)).toThrow(SealedStoreLocked);
      expect(store.chats.done()).toBe(false);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM chats").one().n).toBe(0);
      sealer.unlock();
      expect(store.chats.catchUp(9000)).toBe(3);
      const rows = state.storage.sql.exec("SELECT record, version, sealed FROM chats").toArray();
      expect(rows.every((row) => typeof row.record === "string" && row.version === 1 && row.sealed instanceof ArrayBuffer)).toBe(true);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM outbox").one().n).toBe(outbox);
    });
  });

  it("opens nothing when nothing new was stored, as for each change told and each sync, and opens the backfill's record again once it differs", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      await sideThreads(store, 2);
      store.chats.catchUp(9000);
      expect(
        sealer.counted(() => {
          expect(store.chats.catchUp(9100)).toBe(0);
          expect(store.chats.done()).toBe(true);
        }),
      ).toBe(0);
      // A record written over is opened, read as not there, and the next run writes it again.
      state.storage.sql.exec("UPDATE chats_state SET sealed = ?", new Uint8Array([4, 5, 6]).buffer);
      expect(store.chats.done()).toBe(false);
      expect(store.chats.catchUp(9200)).toBe(0);
      expect(store.chats.done()).toBe(true);
    });
  });

  it("skips an entry whose sealed payload says other than its row, and does the backfill again, harmlessly, when its record doesn't match", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      await sideThreads(store, 2);
      store.chats.catchUp(9000);
      // The row moved without its sealed payload: it isn't read.
      state.storage.sql.exec("UPDATE chats SET last = 99999 WHERE id = 'side-1'");
      expect(store.chats.page(10).rows.map((row) => row.id)).toEqual(["side-2"]);
      state.storage.sql.exec("UPDATE chats SET last = 1015 WHERE id = 'side-1'");
      // The place reached moved without its record: not done, and the next run reads every message again and changes nothing.
      state.storage.sql.exec("UPDATE chats_state SET seq = 1");
      expect(store.chats.done()).toBe(false);
      expect(store.chats.catchUp(9500)).toBe(0);
      expect(store.chats.done()).toBe(true);
      expect(store.chats.page(10).rows.map((row) => [row.id, row.made, row.last])).toEqual([
        ["side-2", 1020, 1025],
        ["side-1", 1010, 1015],
      ]);
    });
  });

  it("rebuilds a damaged entry from all of its thread's messages, so a later run keeps its start time", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      await sideThreads(store, 2);
      store.chats.catchUp(9000);
      await store.transcript.record({ from: "person", text: "Later", clientMessageId: "later", thread: "side-1" }, 20_000);
      state.storage.sql.exec("UPDATE chats SET sealed = ? WHERE id = 'side-1'", new Uint8Array([1, 2, 3]).buffer);
      expect(store.chats.catchUp(21_000)).toBe(1);
      expect(store.chats.get("side", "side-1")).toEqual({ kind: "side", id: "side-1", made: 1010, last: 20_000, at: 21_000 });
      // A mark over a damaged entry rebuilds it the same way.
      state.storage.sql.exec("UPDATE chats SET sealed = ? WHERE id = 'side-2'", new Uint8Array([1, 2, 3]).buffer);
      expect(store.chats.mark("side-2", 30_000, 31_000)).toBe(true);
      expect(store.chats.get("side", "side-2")).toEqual({ kind: "side", id: "side-2", made: 1020, last: 1025, at: 31_000 });
    });
  });

  it("reads a damaged entry or record as not there, never as a throw, and writes it again", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      await sideThreads(store, 2);
      store.chats.catchUp(9000);
      state.storage.sql.exec("UPDATE chats SET sealed = ? WHERE id = 'side-1'", new Uint8Array([1, 2, 3]).buffer);
      state.storage.sql.exec("UPDATE chats_state SET sealed = ?", new Uint8Array([4, 5, 6]).buffer);
      expect(store.chats.page(10).rows.map((row) => row.id)).toEqual(["side-2"]);
      expect(store.chats.done()).toBe(false);
      expect(store.chats.catchUp(9500)).toBe(1);
      expect(store.chats.get("side", "side-1")).toEqual({ kind: "side", id: "side-1", made: 1010, last: 1015, at: 9500 });
      expect(store.chats.done()).toBe(true);
    });
  });
});
