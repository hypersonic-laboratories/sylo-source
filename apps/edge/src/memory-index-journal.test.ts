// Journal items in the memory index (design decision 6): the pass embeds an item's words shortly after it is written or changed, replaces the vector
// when it changes, drops the row of an item that is gone, keeps its queue of numbers alone, waits for keys and a model, and a search over the rows goes by
// meaning and words, by words alone without a model.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { periodRowId, periodWords } from "./journal-index-ids.ts";
import { EMBED_CALLS_A_DAY, MemoryIndexDesk, type MemoryIndexHost } from "./memory-index-desk.ts";
import { type Embedded, type Embedder, EmbedError } from "./model/embed.ts";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { CountingSealer } from "./test-sealer.ts";

const T0 = 1_800_000_000_000;
const GROUPS = [
  ["dog", "beagle", "puppy", "pet"],
  ["flight", "airline", "plane", "united"],
  ["restaurant", "dinner", "osteria", "eating"],
];

class FakeEmbedder implements Embedder {
  model = "fake/embedding";
  calls = 0;
  texts: string[] = [];
  failing: boolean = false;

  async embed(texts: readonly string[]): Promise<Embedded> {
    this.calls += 1;
    this.texts.push(...texts);
    if (this.failing) {
      throw new EmbedError("unavailable");
    }
    const vectors = texts.map((text) => {
      const vector = new Float32Array(INDEX_DIM);
      for (const word of text
        .toLowerCase()
        .split(/[^a-z0-9]+/u)
        .filter((each) => each.length > 2)) {
        const group = GROUPS.findIndex((words) => words.includes(word));
        let hash = 7;
        for (const char of word) {
          hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003;
        }
        const at = group >= 0 ? group : 10 + (hash % (INDEX_DIM - 10));
        vector[at] = (vector[at] ?? 0) + (group >= 0 ? 4 : 1);
      }
      return vector;
    });
    return { vectors, tokens: texts.length * 5, costUsd: 0.000001 };
  }
}

interface Setup {
  readonly desk: MemoryIndexDesk;
  readonly store: SealedStore;
  readonly sealer: CountingSealer;
  readonly embedder: FakeEmbedder;
  readonly storage: DurableObjectStorage;
  /** The items the host reads: number to words and when it changed. Delete an entry to make the item gone. */
  readonly items: Map<number, { text: string; updatedAt: number }>;
}

async function withDesk(use: (setup: Setup) => Promise<void>, over: { embedder?: () => Embedder | undefined } = {}): Promise<void> {
  await runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) => {
    const sealer = new CountingSealer();
    const store = new SealedStore(state.storage, sealer);
    const embedder = new FakeEmbedder();
    const items = new Map<number, { text: string; updatedAt: number }>();
    let now = T0;
    const host: MemoryIndexHost = {
      storage: state.storage,
      index: store.memoryIndex,
      transcript: store.transcript,
      notes: store.notes,
      embedder: over.embedder ?? (() => embedder),
      ready: () => sealer.unlocked,
      turning: () => false,
      serialize: (task) => task(),
      keeping: async () => ({ state: "default" as const }),
      wakeAt: () => undefined,
      keepAlive: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => (now += 1),
      log: () => undefined,
      journal: {
        get: async (seq) => {
          if (!sealer.unlocked) {
            throw new SealedStoreLocked();
          }
          return items.get(seq);
        },
        live: async () => [...items.keys()],
      },
    };
    await use({ desk: new MemoryIndexDesk(host), store, sealer, embedder, storage: state.storage, items });
  });
}

const queue = (storage: DurableObjectStorage): unknown => storage.kv.get("memory-index.journal");
const rows = (storage: DurableObjectStorage): number => Number(storage.sql.exec("SELECT COUNT(*) AS n FROM memory_journal").one().n);

describe("journal items in the index", () => {
  it("queues numbers once, embeds each item and empties the queue", async () => {
    await withDesk(async ({ desk, embedder, storage, items, store }) => {
      items.set(1, { text: "asked for a beagle puppy checklist. wrote it", updatedAt: T0 });
      items.set(2, { text: "booked a united flight. done", updatedAt: T0 });
      desk.journalChanged([1, 2, 2, 1]);
      expect(queue(storage)).toEqual([1, 2]);
      await desk.run();
      expect(embedder.texts).toHaveLength(2);
      expect(rows(storage)).toBe(2);
      expect(queue(storage)).toBeUndefined();
      expect(store.memoryIndex.counts().journal).toBe(2);
      // nothing more to embed: a second pass makes no call
      const calls = embedder.calls;
      await desk.run();
      expect(embedder.calls).toBe(calls);
    });
  });

  it("replaces the vector when an item changes, as a new row version", async () => {
    await withDesk(async ({ desk, embedder, storage, items }) => {
      items.set(1, { text: "beagle puppy walk", updatedAt: T0 });
      desk.journalChanged([1]);
      await desk.run();
      const before = storage.sql.exec("SELECT version, item_version FROM memory_journal WHERE id = 1").one();
      expect(before.item_version).toBe(T0);
      items.set(1, { text: "united flight to Denver", updatedAt: T0 + 5 });
      desk.journalChanged([1]);
      await desk.run();
      const after = storage.sql.exec("SELECT version, item_version FROM memory_journal WHERE id = 1").one();
      expect(Number(after.version)).toBe(Number(before.version) + 1);
      expect(after.item_version).toBe(T0 + 5);
      expect(embedder.texts).toHaveLength(2);
      expect(rows(storage)).toBe(1);
    });
  });

  it("drops the row of an item that is gone, and finds an item the queue missed", async () => {
    await withDesk(async ({ desk, storage, items }) => {
      items.set(1, { text: "beagle puppy walk", updatedAt: T0 });
      items.set(2, { text: "dinner at the osteria", updatedAt: T0 });
      desk.journalChanged([1, 2]);
      await desk.run();
      expect(rows(storage)).toBe(2);
      items.delete(1);
      items.set(3, { text: "united flight booked", updatedAt: T0 });
      await desk.run();
      expect(
        storage.sql
          .exec("SELECT id FROM memory_journal ORDER BY id")
          .toArray()
          .map((row) => Number(row.id)),
      ).toEqual([2, 3]);
    });
  });

  it("embeds a period's summary like an item, makes its row again when the summary is made again, and drops it when it is gone", async () => {
    await withDesk(async ({ desk, embedder, storage, items }) => {
      const week = periodRowId("week", "2026-11-02");
      const summary = { headline: "A week of beagle walks", bullets: ["Puppy checklist written"], stillOpen: [] };
      items.set(week, { text: periodWords(summary), updatedAt: T0 });
      desk.journalChanged([week]);
      await desk.run();
      const before = storage.sql.exec("SELECT version, item_version FROM memory_journal WHERE id = ?", week).one();
      expect(before.item_version).toBe(T0);
      expect(embedder.texts.at(-1)).toContain("beagle walks");
      // made again: a new row version carrying the new words
      items.set(week, { text: periodWords({ ...summary, headline: "A week of flights to Denver" }), updatedAt: T0 + 9 });
      desk.journalChanged([week]);
      await desk.run();
      const after = storage.sql.exec("SELECT version, item_version FROM memory_journal WHERE id = ?", week).one();
      expect(Number(after.version)).toBe(Number(before.version) + 1);
      expect(after.item_version).toBe(T0 + 9);
      expect(embedder.texts.at(-1)).toContain("Denver");
      expect(rows(storage)).toBe(1);
      // erased with the item it rested on: no row is left
      items.delete(week);
      await desk.run();
      expect(rows(storage)).toBe(0);
    });
  });

  it("does nothing without keys and keeps the queue, then goes on when they come", async () => {
    await withDesk(async ({ desk, sealer, storage, items }) => {
      items.set(1, { text: "beagle puppy walk", updatedAt: T0 });
      desk.journalChanged([1]);
      sealer.lock();
      await desk.run();
      expect(rows(storage)).toBe(0);
      expect(queue(storage)).toEqual([1]);
      sealer.unlock();
      await desk.run();
      expect(rows(storage)).toBe(1);
      expect(queue(storage)).toBeUndefined();
    });
  });

  it("keeps the queue when no model is configured", async () => {
    await withDesk(
      async ({ desk, storage, items }) => {
        items.set(1, { text: "beagle puppy walk", updatedAt: T0 });
        desk.journalChanged([1]);
        await desk.run();
        expect(rows(storage)).toBe(0);
        expect(queue(storage)).toEqual([1]);
      },
      { embedder: () => undefined },
    );
  });

  it("keeps the queue when the model fails, and tries again", async () => {
    await withDesk(async ({ desk, embedder, storage, items }) => {
      items.set(1, { text: "beagle puppy walk", updatedAt: T0 });
      desk.journalChanged([1]);
      embedder.failing = true;
      await desk.run();
      expect(rows(storage)).toBe(0);
      expect(queue(storage)).toEqual([1]);
      embedder.failing = false;
      await desk.run();
      expect(rows(storage)).toBe(1);
    });
  });

  it("stops at the day's calls", async () => {
    await withDesk(async ({ desk, embedder, storage, items }) => {
      storage.kv.put("memory-index.day", { day: new Date(T0).toISOString().slice(0, 10), calls: EMBED_CALLS_A_DAY, usd: 0, queries: 0 });
      items.set(1, { text: "beagle puppy walk", updatedAt: T0 });
      desk.journalChanged([1]);
      await desk.run();
      expect(embedder.calls).toBe(0);
      expect(queue(storage)).toEqual([1]);
    });
  });

  it("holds only numbers in the clear and keeps nothing for the backend", async () => {
    await withDesk(async ({ desk, storage, items }) => {
      items.set(1, { text: "unmistakable harbour words", updatedAt: T0 });
      desk.journalChanged([1]);
      expect(JSON.stringify(queue(storage))).not.toContain("harbour");
      await desk.run();
      const sealed = storage.sql.exec("SELECT sealed FROM memory_journal").one().sealed as ArrayBuffer;
      expect(new TextDecoder().decode(sealed)).not.toContain("harbour");
      expect(storage.sql.exec("SELECT COUNT(*) AS n FROM outbox WHERE kind LIKE 'memory-index%'").one().n).toBe(0);
    });
  });
});

/** A two-letter tag that tells texts apart for a person but adds no word to the stand-in model or the search (a word needs three letters). */
const tag = (at: number): string => `${String.fromCharCode(97 + Math.floor(at / 26))}${String.fromCharCode(97 + (at % 26))}`;

describe("searching the journal's items", () => {
  it("finds an item by meaning in other words, and by words", async () => {
    await withDesk(async ({ desk, items }) => {
      items.set(1, { text: "beagle puppy vet visit", updatedAt: T0 });
      items.set(2, { text: "united flight to Denver", updatedAt: T0 });
      items.set(3, { text: "dinner at the osteria", updatedAt: T0 });
      desk.journalChanged([1, 2, 3]);
      await desk.run();
      const byMeaning = await desk.searchJournal("my pet dog", 3);
      expect(byMeaning.wordsOnly).toBe(false);
      expect(byMeaning.hits[0]).toMatchObject({ seq: 1 });
      expect(byMeaning.hits.find((hit) => hit.seq === 1)?.how).toMatch(/meaning|both/);
      const byWords = await desk.searchJournal("flight to Denver", 3);
      expect(byWords.hits[0]).toMatchObject({ seq: 2 });
    });
  });

  it("never finds an item that was erased or replaced since the last pass", async () => {
    await withDesk(async ({ desk, items }) => {
      items.set(1, { text: "beagle puppy vet visit", updatedAt: T0 });
      items.set(2, { text: "united flight to Denver", updatedAt: T0 });
      desk.journalChanged([1, 2]);
      await desk.run();
      items.delete(2);
      const found = await desk.searchJournal("flight to Denver", 3);
      expect(found.hits.map((hit) => hit.seq)).not.toContain(2);
    });
  });

  it("goes by words alone when the query's vector can't be made", async () => {
    await withDesk(async ({ desk, embedder, items }) => {
      items.set(1, { text: "beagle puppy vet visit", updatedAt: T0 });
      items.set(2, { text: "united flight to Denver", updatedAt: T0 });
      desk.journalChanged([1, 2]);
      await desk.run();
      embedder.failing = true;
      const found = await desk.searchJournal("Denver flight", 3);
      expect(found.wordsOnly).toBe(true);
      expect(found.hits[0]).toMatchObject({ seq: 2, how: "words" });
    });
  });

  it("brings back the newest of a word said in hundreds of items, whatever order the rows were read in", async () => {
    await withDesk(async ({ desk, items }) => {
      for (let seq = 1; seq <= 130; seq += 1) {
        items.set(seq, { text: `gym session ${tag(seq)} went fine`, updatedAt: T0 + seq });
      }
      desk.journalChanged([...items.keys()]);
      for (let pass = 0; pass < 12; pass += 1) {
        await desk.run();
      }
      const found = await desk.searchJournal("gym", 6);
      expect(found.hits.map((hit) => hit.seq).slice(0, 3)).toEqual([130, 129, 128]);
      // The 60 the words keep are the newest 60 of the 130, not the first 60 the scan met.
      expect(Math.min(...found.hits.map((hit) => hit.seq))).toBeGreaterThan(130 - 60);
    });
  });

  it("refuses without keys", async () => {
    await withDesk(async ({ desk, sealer }) => {
      sealer.lock();
      await expect(desk.searchJournal("anything", 3)).rejects.toBeInstanceOf(SealedStoreLocked);
    });
  });
});
