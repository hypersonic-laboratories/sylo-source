// Search by meaning on a sealed store in workerd: the pass takes in every message of every thread and the notes, the search finds what is near by
// meaning in other words, a deleted message or an erased thread leaves no row, no key means no search, and the rows hold none of the words.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { Details } from "./details.ts";
import { KeepingDesk } from "./keeping.ts";
import { EMBED_CALLS_A_DAY, INDEX_BATCH, MemoryIndexDesk, type MemoryIndexHost, sourcesFor } from "./memory-index-desk.ts";
import { type Embedded, type Embedder, EmbedError } from "./model/embed.ts";
import { Allowance } from "./notes.ts";
import { REPLACED_NOTES_KEY, RemovedNotes } from "./removed-notes.ts";
import { RemovedValues, TAKEN_OUT } from "./removed-values.ts";
import { type RecordContext, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { CountingSealer } from "./test-sealer.ts";

const T0 = 1_800_000_000_000;

/** A two-letter tag that tells texts apart for a person but adds no word to the stand-in model or the search (a word needs three letters). */
const tag = (at: number): string => `${String.fromCharCode(97 + Math.floor(at / 26))}${String.fromCharCode(97 + (at % 26))}`;
const GROUPS = [
  ["dog", "beagle", "puppy", "pet"],
  ["sister", "sibling", "brother"],
  ["restaurant", "dinner", "osteria", "eating"],
  ["flight", "airline", "plane", "united"],
];

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

/** A stand-in for the model: words of one group point the same way, any other word its own way. */
class FakeEmbedder implements Embedder {
  model = "fake/embedding";
  calls = 0;
  texts = 0;
  failing: boolean = false;
  onCall: (() => void) | undefined;

  async embed(texts: readonly string[]): Promise<Embedded> {
    this.calls += 1;
    this.onCall?.();
    this.texts += texts.length;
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

/** A sealer that, like the real one, opens an envelope only under the id it was sealed for and fails on anything else. */
class BindingSealer extends CountingSealer {
  readonly #bound = new Map<string, string>();

  override seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array {
    const envelope = super.seal(ctx, plaintext);
    this.#bound.set(tailOf(envelope), ctx.id);
    return envelope;
  }

  override open(ctx: RecordContext, envelope: Uint8Array): Uint8Array {
    if (this.#bound.get(tailOf(envelope)) !== ctx.id) {
      throw new Error("open failed");
    }
    return super.open(ctx, envelope);
  }
}

const tailOf = (envelope: Uint8Array): string => Array.from(envelope.slice(-16), (byte) => byte.toString(16).padStart(2, "0")).join("");

interface Setup {
  readonly store: SealedStore;
  readonly sealer: CountingSealer;
  readonly embedder: FakeEmbedder;
  readonly desk: MemoryIndexDesk;
  readonly storage: DurableObjectStorage;
  readonly wakes: number[];
}

async function withDesk(
  use: (setup: Setup) => Promise<void>,
  over: {
    embedder?: () => Embedder | undefined;
    keeping?: MemoryIndexHost["keeping"];
    sealer?: () => CountingSealer;
    yielding?: () => boolean;
    removed?: (store: SealedStore) => NonNullable<MemoryIndexHost["removed"]>;
    unsaid?: (store: SealedStore) => NonNullable<MemoryIndexHost["unsaid"]>;
    replacedSaid?: (store: SealedStore) => NonNullable<MemoryIndexHost["replacedSaid"]>;
  } = {},
): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const sealer = over.sealer?.() ?? new CountingSealer();
    const store = new SealedStore(state.storage, sealer);
    const embedder = new FakeEmbedder();
    const wakes: number[] = [];
    let now = T0 + 3_600_000;
    const host: MemoryIndexHost = {
      storage: state.storage,
      index: store.memoryIndex,
      transcript: store.transcript,
      notes: store.notes,
      embedder: over.embedder ?? (() => embedder),
      ready: () => sealer.unlocked,
      turning: () => false,
      ...(over.yielding === undefined ? {} : { yielding: over.yielding }),
      serialize: (task) => task(),
      keeping: over.keeping ?? (async () => ({ state: "default" as const })),
      ...(over.removed === undefined ? {} : { removed: over.removed(store) }),
      ...(over.unsaid === undefined ? {} : { unsaid: over.unsaid(store) }),
      ...(over.replacedSaid === undefined ? {} : { replacedSaid: over.replacedSaid(store) }),
      wakeAt: (at) => void wakes.push(at),
      keepAlive: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => (now += 1),
      log: () => undefined,
    };
    await use({ store, sealer, embedder, desk: new MemoryIndexDesk(host), storage: state.storage, wakes });
  });
}

async function say(store: SealedStore, text: string, at: number, thread?: string): Promise<number> {
  const stored = await store.transcript.admit(
    { from: "person", text, clientMessageId: `c-${at}-${text.length}`, ...(thread === undefined ? {} : { thread }) },
    at,
  );
  return stored.message.seq;
}

const rows = (storage: DurableObjectStorage, table: string): number => Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);

/** A model that never answers until it is cut off, as a slow provider does. */
class HangingEmbedder implements Embedder {
  model = "fake/embedding";
  started = false;
  signalled = false;
  calls = 0;

  embed(_texts: readonly string[], signal?: AbortSignal): Promise<Embedded> {
    this.calls += 1;
    this.started = true;
    this.signalled = signal !== undefined;
    return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new EmbedError("unavailable")), { once: true }));
  }
}

/** A model that answers when the test lets it: the time between a note being read and its vector being filed. */
class GatedEmbedder extends FakeEmbedder {
  readonly #begun = Promise.withResolvers<void>();
  readonly #gate = Promise.withResolvers<void>();
  readonly started = this.#begun.promise;
  readonly release = this.#gate.resolve;

  override async embed(texts: readonly string[]): Promise<Embedded> {
    this.#begun.resolve();
    await this.#gate.promise;
    return super.embed(texts);
  }
}

describe("the notes are not all opened for a message", () => {
  it("opens no note for a pass after a message alone, opens them once a note is said to change, and again when an hour has gone", async () => {
    await withDesk(async ({ store, desk, embedder, storage }) => {
      await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      desk.soon();
      await desk.run();
      expect(store.memoryIndex.counts().notes).toBe(1);
      const list = vi.spyOn(store.notes, "list");
      await say(store, "we went to the lake today", T0 + 1);
      desk.soon({ notes: false });
      await desk.run();
      expect(list).not.toHaveBeenCalled();
      expect(store.memoryIndex.counts().messages).toBe(1);
      // a note changed: said, so the notes are looked through and the new one is taken in
      await store.notes.add("Their sister lives in Denver", T0 + 2, { outside: false });
      desk.soon();
      await desk.run();
      expect(list).toHaveBeenCalled();
      expect(store.memoryIndex.counts().notes).toBe(2);
      // one nothing said changed is found by the hourly look
      await store.notes.add("They like the osteria downtown", T0 + 3, { outside: false });
      await desk.run();
      expect(store.memoryIndex.counts().notes).toBe(2);
      const kept = storage.kv.get("memory-index.notes") as { at: number; dirty: number };
      storage.kv.put("memory-index.notes", { at: kept.at - 61 * 60_000, dirty: 0 });
      await desk.run();
      expect(store.memoryIndex.counts().notes).toBe(3);
      expect(embedder.calls).toBeGreaterThan(0);
    });
  });
});

describe("taking messages in", () => {
  it("indexes every message of every thread, once, and a message that says nothing gets only a mark", async () => {
    await withDesk(async ({ store, desk, embedder, storage }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      await say(store, "ok", T0 + 1);
      await say(store, "my sister lives in Denver and works at a brewery", T0 + 2, "side-1");
      await desk.run();
      expect(store.memoryIndex.counts()).toEqual({ messages: 3, parts: 2, notes: 0, journal: 0 });
      expect(rows(storage, "memory_messages")).toBe(3);
      const calls = embedder.calls;
      await desk.run();
      expect(embedder.calls).toBe(calls);
      await say(store, "the new office is on Lamar boulevard downtown", T0 + 3);
      await desk.run();
      expect(store.memoryIndex.counts().parts).toBe(3);
    });
  });

  it("holds none of the words, and keeps nothing for the backend", async () => {
    await withDesk(async ({ store, desk, storage }) => {
      await say(store, "cn-er-41c7 harbour unmistakable words", T0);
      await desk.run();
      const sealed = storage.sql.exec("SELECT sealed FROM memory_messages WHERE sealed IS NOT NULL").one().sealed as ArrayBuffer;
      expect(new TextDecoder().decode(sealed)).not.toContain("harbour");
      expect(storage.sql.exec("SELECT COUNT(*) AS n FROM outbox WHERE kind LIKE 'memory-index%'").one().n).toBe(0);
    });
  });

  it("does nothing without keys, and goes on when they come", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      sealer.lock();
      await desk.run();
      expect(store.memoryIndex.counts().messages).toBe(0);
      sealer.unlock();
      await desk.run();
      expect(store.memoryIndex.counts().messages).toBe(1);
    });
  });

  it("stops at the day's calls, and starts again the next day", async () => {
    await withDesk(async ({ store, desk, storage, embedder, wakes }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      storage.kv.put("memory-index.day", { day: new Date(T0 + 3_600_000).toISOString().slice(0, 10), calls: EMBED_CALLS_A_DAY, usd: 0, queries: 0 });
      await desk.run();
      expect(embedder.calls).toBe(0);
      expect(wakes.at(-1) ?? 0).toBeGreaterThan(T0 + 3_600_000 + 3_600_000);
    });
  });

  it("makes the rows again when the model changes", async () => {
    await withDesk(async ({ store, desk, embedder }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      await desk.run();
      embedder.model = "fake/other";
      const before = embedder.texts;
      await desk.run();
      expect(embedder.texts).toBe(before + 1);
    });
  });

  it("stops between batches when a turn's work falls due, and takes the rest in on the next pass", async () => {
    let due = false;
    await withDesk(
      async ({ store, desk, embedder, wakes }) => {
        for (let at = 0; at < INDEX_BATCH + 8; at += 1) {
          await say(store, `message number ${at} about the beagle`, T0 + at);
        }
        embedder.onCall = () => {
          due = true;
        };
        await desk.run();
        expect(embedder.calls).toBe(1);
        expect(store.memoryIndex.counts().messages).toBe(INDEX_BATCH);
        expect(wakes.length).toBeGreaterThan(0);
        due = false;
        await desk.run();
        expect(store.memoryIndex.counts().messages).toBe(INDEX_BATCH + 8);
      },
      { yielding: () => due },
    );
  });

  it("cuts a call going when work falls due, without counting it as a failure", async () => {
    const hanging = new HangingEmbedder();
    await withDesk(
      async ({ store, desk, storage, wakes }) => {
        await say(store, "we adopted a beagle from the shelter in June", T0);
        await desk.run();
        expect(hanging.signalled).toBe(true);
        expect(store.memoryIndex.counts().messages).toBe(0);
        expect(storage.kv.get("memory-index.fails")).toBeUndefined();
        expect(wakes.length).toBeGreaterThan(0);
      },
      { embedder: () => hanging, yielding: () => hanging.started },
    );
  });

  it("starts no messages call after a notes call was cut", async () => {
    const hanging = new HangingEmbedder();
    await withDesk(
      async ({ store, desk }) => {
        await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
        await say(store, "we adopted a beagle from the shelter in June", T0 + 1);
        await desk.run();
        expect(hanging.calls).toBe(1);
        expect(store.memoryIndex.counts().messages).toBe(0);
      },
      { embedder: () => hanging, yielding: () => hanging.started },
    );
  });

  it("waits and tries again when the model fails, without losing its place", async () => {
    await withDesk(async ({ store, desk, embedder, wakes }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      embedder.failing = true;
      await desk.run();
      expect(store.memoryIndex.counts().messages).toBe(0);
      expect(wakes.length).toBeGreaterThan(0);
      embedder.failing = false;
      await desk.run();
      expect(store.memoryIndex.counts().messages).toBe(1);
    });
  });
});

describe("searching", () => {
  it("finds a message in other words, in any thread, with its place", async () => {
    await withDesk(async ({ store, desk }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      const sister = await say(store, "my sibling lives in Denver and works at a brewery", T0 + 1, "side-1");
      await say(store, "the quarterly deck is due on Friday morning", T0 + 2);
      await desk.run();
      const found = await desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false });
      expect(found.chats.map((hit) => hit.excerpt)).toEqual(["we adopted a beagle from the shelter in June"]);
      expect(found.chats[0]?.how).toBe("meaning");
      expect(found.wordsOnly).toBe(false);
      const other = await desk.search({ query: "where is my sister", sources: "chats", limit: 6, readsSensitive: false });
      expect(other.chats[0]).toMatchObject({ seq: sister, thread: "side-1" });
    });
  });

  it("never finds a task's progress line as something your Sylo said", async () => {
    await withDesk(async ({ store, desk }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      await store.transcript.commit(
        { from: "sylo", text: "Looking up a pet beagle, so far: searched 3 times.", messageId: "progress-x1", runId: "r1" },
        T0 + 1,
      );
      await desk.run();
      const found = await desk.search({ query: "beagle", sources: "chats", limit: 6, readsSensitive: false });
      expect(found.chats.map((hit) => hit.excerpt)).toEqual(["we adopted a beagle from the shelter in June"]);
    });
  });

  it("embeds a query of any length: one short word finds a message by meaning, and so does a note's search", async () => {
    await withDesk(async ({ store, desk, embedder }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0);
      await say(store, "the quarterly deck is due on Friday morning", T0 + 1);
      await desk.run();
      const before = embedder.texts;
      const found = await desk.search({ query: "pet", sources: "chats", limit: 6, readsSensitive: false });
      expect(embedder.texts).toBe(before + 1);
      expect(found.wordsOnly).toBe(false);
      expect(found.chats.map((hit) => [hit.excerpt, hit.how])).toEqual([["we adopted a beagle from the shelter in June", "meaning"]]);
    });
  });

  it("finds a message by a single word of its own, however short the query", async () => {
    await withDesk(async ({ store, desk }) => {
      await say(store, "booked the Memmo hotel for the Lisbon trip", T0);
      await say(store, "the quarterly deck is due on Friday morning", T0 + 1);
      await desk.run();
      for (const query of ["hotel", "Hotel", "HOTEL"]) {
        const found = await desk.search({ query, sources: "chats", limit: 6, readsSensitive: false });
        expect(found.chats.map((hit) => hit.excerpt)).toEqual(["booked the Memmo hotel for the Lisbon trip"]);
      }
    });
  });

  it("brings back the newest of a word said in hundreds of messages, though it was indexed last", async () => {
    await withDesk(async ({ store, desk }) => {
      for (let at = 0; at < 420; at += 1) {
        await say(store, at % 3 === 0 ? `gym session ${tag(at)} went fine` : `tuesday errand ${tag(at)} done`, T0 + at);
      }
      for (let pass = 0; pass < 12; pass += 1) {
        await desk.run();
      }
      const newest = await say(store, `gym session ${tag(500)} went fine`, T0 + 1000);
      await desk.run();
      for (const query of ["gym", "Gym"]) {
        const found = await desk.search({ query, sources: "chats", limit: 6, readsSensitive: false });
        expect(found.chats[0]?.seq).toBe(newest);
      }
    });
  });

  it("brings back the newest of a word said in hundreds of notes, though they were indexed in order", async () => {
    await withDesk(async ({ store, desk }) => {
      let newest = 0;
      for (let at = 0; at < 130; at += 1) {
        newest = (await store.notes.add(`gym session ${tag(at)} went fine`, T0 + at, { outside: false })).id;
      }
      for (let pass = 0; pass < 12; pass += 1) {
        await desk.run();
      }
      const found = await desk.search({ query: "gym", sources: "notes", limit: 6, readsSensitive: false });
      expect(found.notes[0]?.id).toBe(newest);
      // The 60 the words keep are the newest 60 of the 130, not the first 60 met.
      expect(Math.min(...found.notes.map((note) => note.at))).toBeGreaterThan(T0 + 130 - 60);
    });
  });

  it("R5 S2: a note a newer one replaced stays out of a lab search unless the person asks about the history", async () => {
    await withDesk(async ({ store, desk }) => {
      const old = await store.notes.add("my personal best in the charity 5K is 27:12", T0, { outside: false });
      const now = await store.notes.add("my personal best in the charity 5K is 25:50", T0 + 1000, { outside: false });
      await store.notes.edit(old.id, old.version, { faded: true, replacedBy: now.id, until: "2026-11-15" }, T0 + 2000, "sylo");
      for (let pass = 0; pass < 4; pass += 1) {
        await desk.run();
      }
      const ids = async (leaveOutReplaced: boolean) =>
        (
          await desk.search({
            query: "charity 5K personal best",
            sources: "notes",
            limit: 6,
            readsSensitive: false,
            ...(leaveOutReplaced ? { leaveOutReplaced } : {}),
          })
        ).notes.map((note) => note.id);
      expect(await ids(true)).toEqual([now.id]);
      // asked about, or outside lab, the history is found as it always was
      expect((await ids(false)).sort()).toEqual([old.id, now.id].sort());
    });
  });

  it("puts the newer version of a fact before the older that sits nearer the question, in a chat", async () => {
    await withDesk(async ({ store, desk }) => {
      // Two versions of one thing (the cosine between them is 0.97); the older says less, so it is nearer to the question. Recency settles it for the newer.
      await say(store, "my pet beagle", T0);
      const newer = await say(store, "my pet beagle named Biscuit adopted from the shelter", T0 + 1000);
      await desk.run();
      const found = await desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false });
      expect(found.chats.map((hit) => hit.seq)).toHaveLength(2);
      expect(found.chats[0]?.seq).toBe(newer);
    });
  });

  it("shows a note found by meaning alone beside a crowd of notes the start of a word matches", async () => {
    await withDesk(async ({ store, desk }) => {
      // Eight notes hold "sister" (the scan's words, and `sylo note search`'s own match by the start of a word); the one that answers says "brother" and is nearest.
      for (let at = 0; at < 8; at += 1) {
        await store.notes.add(`sister ${tag(at)} visit trip`, T0 + at, { outside: false });
      }
      const answer = (await store.notes.add("brother Jon", T0 + 100, { outside: false })).id;
      for (let pass = 0; pass < 3; pass += 1) {
        await desk.run();
      }
      const found = await desk.search({ query: "sister", sources: "notes", limit: 6, readsSensitive: false });
      expect(found.notes.map((note) => note.id)).toContain(answer);
      expect(found.notes).toHaveLength(6);
    });
  });

  it("says how many rows hold the words when more than the lists show, and only when every one of them may be shown", async () => {
    await withDesk(async ({ store, desk }) => {
      for (let at = 0; at < 90; at += 1) {
        await say(store, `gym session ${tag(at)} went fine`, T0 + at);
      }
      await store.notes.add("gym every monday and thursday", T0 + 200, { outside: false });
      for (let at = 0; at < 3; at += 1) {
        await say(store, `kayak trip ${tag(at)} was fun`, T0 + 300 + at);
      }
      // A message long enough to be cut into two parts, the word in each, is one message that holds it.
      await say(store, `gym ${"filler ".repeat(260)} gym ${"filler ".repeat(100)}`, T0 + 400);
      for (let pass = 0; pass < 12; pass += 1) {
        await desk.run();
      }
      const ask = (over: Partial<Parameters<MemoryIndexDesk["search"]>[0]> = {}) =>
        desk.search({ query: "gym", sources: "all", limit: 6, readsSensitive: true, ...over });
      const found = await ask();
      expect(found.chats).toHaveLength(6);
      expect(found.crowd).toEqual({ notes: 1, chats: 91 });
      // Not when the lists hold them all.
      expect((await ask({ query: "kayak" })).chats).toHaveLength(3);
      expect((await ask({ query: "kayak" })).crowd).toBeUndefined();
      // Not when a count could include what this work may not see, nor for days (which list all of them, with a count of their own).
      expect((await ask({ readsSensitive: false })).crowd).toBeUndefined();
      expect((await ask({ range: { fromAt: T0, beforeAt: T0 + 1000 } })).crowd).toBeUndefined();
    });
    const keeping = { state: "set" as const, keeping: { remember: true, say: true, leaveOut: ["Denver"], at: T0, version: 1 } };
    await withDesk(
      async ({ store, desk }) => {
        for (let at = 0; at < 20; at += 1) {
          await say(store, `gym session ${tag(at)} went fine`, T0 + at);
        }
        await desk.run();
        const found = await desk.search({ query: "gym", sources: "chats", limit: 6, readsSensitive: true });
        expect(found.chats).toHaveLength(6);
        expect(found.crowd).toBeUndefined();
      },
      { keeping: async () => keeping },
    );
  });

  it("never shows a tap on a quick reply as something the person said: not found by its meaning, and not filled in from the days", async () => {
    await withDesk(async ({ store, desk }) => {
      const typed = await say(store, "we adopted a beagle from the shelter in June", T0);
      await store.transcript.admit(
        { from: "person", text: "Yes, our beagle is called Rex and her vet is Dr Ames", clientMessageId: "tap-1", tapped: "outside" },
        T0 + 1,
      );
      await desk.run();
      const found = await desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false });
      expect(found.chats.map((hit) => hit.seq)).toEqual([typed]);
      const range = { from: "2027-01-12", to: "2027-01-14", fromAt: T0 - 1000, beforeAt: T0 + 1000 };
      const days = await desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false, range });
      expect(days.chats.map((hit) => hit.seq)).toEqual([typed]);
    });
  });

  it("goes by words alone, and says so, when the model cannot be reached", async () => {
    await withDesk(async ({ store, desk, embedder }) => {
      await say(store, "booked Osteria Lupo for Ana's birthday dinner", T0);
      await desk.run();
      embedder.failing = true;
      const found = await desk.search({ query: "Osteria Lupo", sources: "chats", limit: 6, readsSensitive: false });
      expect(found.wordsOnly).toBe(true);
      expect(found.chats).toHaveLength(1);
    });
  });

  it("finds notes by meaning too, and leaves out a sensitive one unless this work may read it", async () => {
    await withDesk(async ({ store, desk }) => {
      await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await store.notes.add("Takes a medicine for a thyroid condition every morning", T0 + 1, { outside: false, sensitive: true });
      await desk.run();
      const found = await desk.search({ query: "what pet do they have", sources: "notes", limit: 6, readsSensitive: false });
      expect(found.notes.map((note) => note.text)).toEqual(["Their dog is a beagle named Biscuit"]);
      const medicine = await desk.search({ query: "thyroid medicine", sources: "notes", limit: 6, readsSensitive: true });
      expect(medicine.notes.map((note) => note.text)).toContain("Takes a medicine for a thyroid condition every morning");
      const hidden = await desk.search({ query: "thyroid medicine", sources: "notes", limit: 6, readsSensitive: false });
      expect(hidden.notes).toEqual([]);
    });
  });

  it("hides a message the sensitive floor reads as sensitive, unless this work may read it", async () => {
    await withDesk(async ({ store, desk }) => {
      await say(store, "my doctor changed my blood pressure medication last week", T0);
      await desk.run();
      expect((await desk.search({ query: "blood pressure medication", sources: "chats", limit: 6, readsSensitive: false })).chats).toEqual([]);
      expect((await desk.search({ query: "blood pressure medication", sources: "chats", limit: 6, readsSensitive: true })).chats).toHaveLength(1);
    });
  });

  it("leaves out a message that names a topic the person asked to leave out", async () => {
    const keeping = { state: "set" as const, keeping: { remember: true, say: true, leaveOut: ["Denver"], at: T0, version: 1 } };
    await withDesk(
      async ({ store, desk }) => {
        await say(store, "my sibling lives in Denver and works at a brewery", T0);
        await say(store, "we adopted a beagle from the shelter in June", T0 + 1);
        await desk.run();
        const found = await desk.search({ query: "where does my sister live", sources: "chats", limit: 6, readsSensitive: false });
        expect(found.chats).toEqual([]);
      },
      { keeping: async () => keeping },
    );
  });

  it("finds nothing about someone the person asked to forget: a topic sylo note forget left out hides their chats and notes from then on", async () => {
    // The setting is read through the desk `sylo note forget` writes it with (`KeepingDesk.leaveOut`), over the store's own sealed setting.
    let read: MemoryIndexHost["keeping"] = async () => ({ state: "default" });
    await withDesk(
      async ({ store, desk }) => {
        const keeping = new KeepingDesk({
          keeping: store.keeping,
          marker: () => "store-a",
          now: () => T0,
          ready: () => true,
          broadcast: () => undefined,
          sendTo: () => undefined,
          rekey: () => undefined,
          changed: () => undefined,
          failed: (error) => {
            throw error;
          },
          log: () => undefined,
        });
        read = () => keeping.read();
        await say(store, "my friend Marco just moved to Turin, he works at a bakery there. remember that", T0);
        await say(store, "we adopted a beagle from the shelter in June", T0 + 1);
        await store.notes.add("Marco moved to Turin", T0 + 2, { outside: false, about: [{ kind: "person", name: "Marco" }] });
        await store.notes.add("He works at a bakery in Turin", T0 + 3, { outside: false, about: [{ kind: "person", name: "Marco" }] });
        await desk.run();
        const ask = (query: string) => desk.search({ query, sources: "all", limit: 6, readsSensitive: true });
        expect((await ask("Marco Turin")).chats).toHaveLength(1);
        expect((await ask("Marco Turin")).notes).toHaveLength(2);

        expect(await keeping.leaveOut("Marco")).toBe("added");
        for (const query of ["Marco", "Turin", "where does Marco live", "bakery"]) {
          const found = await ask(query);
          expect(found.chats).toEqual([]);
          expect(found.notes).toEqual([]);
        }
        // Everything else is found as before.
        expect((await ask("beagle")).chats).toHaveLength(1);
      },
      { keeping: () => read() },
    );
  });

  it("never brings back a detail the person removed (bench r687): the chats that said it show it as taken out, a note that holds it is not found, and the rest is found as before", async () => {
    // The details' store over the same sealed profile: `sylo details add` keeps the passport, `sylo details remove` takes it out and marks its value.
    let details: Details | undefined;
    const removed = (store: SealedStore): NonNullable<MemoryIndexHost["removed"]> => {
      details = new Details({
        profile: store.profile,
        ready: () => true,
        allowance: new Allowance(30),
        now: () => T0,
        serialize: (task) => task(),
        sendTo: () => undefined,
        broadcast: () => undefined,
        kept: () => undefined,
        rekey: () => undefined,
        failed: (error) => {
          throw error;
        },
        log: () => undefined,
      });
      const kept = details;
      return async () => new RemovedValues(await kept.gone());
    };
    await withDesk(
      async ({ store, desk }) => {
        await store.profile.set({ name: "Qxwren", character: "hedgehog", at: T0 });
        const asked = "save my passport number C83920174, it expires 2030";
        await say(store, asked, T0);
        await store.transcript.commit({ from: "sylo", text: "Saved your passport number C83920174, expiring 2030.", messageId: "m-saved" }, T0 + 1);
        await say(store, "on second thought, take my passport number out of what you keep", T0 + 2);
        await say(store, "we adopted a beagle from the shelter in June", T0 + 3);
        await store.notes.add("Passport number C83920174, expires 2030", T0 + 4, { outside: false });
        await store.notes.add("Has a beagle from the shelter", T0 + 5, { outside: false });
        const book = details?.book(
          () => true,
          undefined,
          async () => true,
          async () => ({ own: [{ text: asked, origin: "typed" as const }], context: [], answered: [] }),
        );
        const saved = await book?.change({ op: "put", detail: { type: "id", value: "C83920174", label: "Passport", expires: "2030" } });
        await desk.run();
        const ask = (query: string) => desk.search({ query, sources: "all", limit: 6, readsSensitive: true });
        // Kept, it is found as it was said.
        expect(JSON.stringify(await ask("passport number"))).toContain("C83920174");

        expect(await book?.change({ op: "remove", id: saved?.ok === true ? saved.id : "" })).toMatchObject({ ok: true });
        for (const query of ["passport number", "what's my passport number?", "C83920174", "expires 2030"]) {
          const found = await ask(query);
          expect(JSON.stringify(found)).not.toContain("C83920174");
          expect(JSON.stringify(found)).not.toContain("83920174");
          expect(found.notes.map((note) => note.text)).not.toContain("Passport number C83920174, expires 2030");
        }
        const chats = (await ask("passport number")).chats.map((hit) => hit.excerpt);
        expect(chats).toContain(`save my passport number ${TAKEN_OUT}, it expires 2030`);
        expect(chats).toContain(`Saved your passport number ${TAKEN_OUT}, expiring 2030.`);
        // Everything else is found as before.
        expect((await ask("beagle")).chats.map((hit) => hit.excerpt)).toEqual(["we adopted a beagle from the shelter in June"]);
        expect((await ask("beagle")).notes.map((note) => note.text)).toEqual(["Has a beagle from the shelter"]);
        // The sweep's look at what a message touches does not see the note either.
        const related = await desk.relatedFactIds("my passport number", 6);
        expect(related).toHaveLength(0);
      },
      { removed },
    );
  });

  it("never brings back a note the person removed from the chat it was said in (bench mem-forget-plan): that turn and the one that removed it are no hit, the rest is found as before", async () => {
    let removedNotes: RemovedNotes | undefined;
    const unsaid = (store: SealedStore): NonNullable<MemoryIndexHost["unsaid"]> => {
      const made = new RemovedNotes({ checkpoints: store.checkpoints, transcript: store.transcript });
      removedNotes = made;
      return () => made.unsaid();
    };
    await withDesk(
      async ({ store, desk }) => {
        const kept = await say(store, "remember I'm thinking of proposing to Ines in December", T0);
        await store.transcript.commit({ from: "sylo", text: "Noted: you're thinking of proposing to Ines in December.", messageId: "m-noted" }, T0 + 1);
        const forget = await say(store, "actually forget that, I don't want it written down anywhere", T0 + 2);
        await store.transcript.commit({ from: "sylo", text: "Done, the note about proposing to Ines is out.", messageId: "m-out" }, T0 + 3);
        await say(store, "my sister's wedding is in December, in Porto", T0 + 4);
        await store.transcript.commit({ from: "sylo", text: "A December wedding in Porto sounds lovely.", messageId: "m-porto" }, T0 + 5);
        const note = await store.notes.add("Thinking of proposing to Ines in December", T0 + 1, { outside: false, seq: kept });
        await desk.run();
        const ask = (query: string) => desk.search({ query, sources: "all", limit: 6, readsSensitive: true });
        // Before the removal, the chat that said it is found.
        expect(JSON.stringify(await ask("Ines"))).toContain("proposing to Ines");

        // `sylo note remove` in the turn the person's "forget that" began: the note goes, and the turn that kept it and this one are marked.
        await store.notes.removeSeen([{ id: note.id, version: note.version }], T0 + 3);
        expect(await removedNotes?.removed([{ id: note.id, seqs: [kept, forget] }], T0 + 3)).toBe(true);
        for (const query of ["Ines", "proposal", "proposing", "is there anything you know about my plans for december?", "forget that"]) {
          const found = await ask(query);
          expect(JSON.stringify(found), query).not.toMatch(/Ines|propos/iu);
          expect(
            found.chats.map((hit) => hit.seq),
            query,
          ).not.toContain(kept);
        }
        // The other December message, and the reply to it, are found as before.
        expect((await ask("december wedding")).chats.map((hit) => hit.excerpt)).toEqual(
          expect.arrayContaining(["my sister's wedding is in December, in Porto"]),
        );
        expect((await ask("Porto wedding")).chats.map((hit) => hit.excerpt).toSorted()).toEqual([
          "A December wedding in Porto sounds lovely.",
          "my sister's wedding is in December, in Porto",
        ]);
        // A search of the days the messages were said in leaves them out too, and still lists the rest.
        const ranged = await desk.search({ query: "december", sources: "chats", limit: 6, readsSensitive: true, range: { fromAt: T0, beforeAt: T0 + 1000 } });
        expect(JSON.stringify(ranged)).not.toMatch(/Ines|propos/iu);
        expect(ranged.chats.map((hit) => hit.excerpt)).toContain("my sister's wedding is in December, in Porto");

        // Put back in its ten minutes, the note's chats are found again.
        await removedNotes?.putBack(note.id);
        expect(JSON.stringify(await ask("Ines"))).toContain("proposing to Ines");
      },
      { unsaid },
    );
  });

  it("R5 S2b: the chat that said a value a newer note replaced is no hit of a lab search unless the person asks about the past (bench v-correct)", async () => {
    let replaced: RemovedNotes | undefined;
    const replacedSaid = (store: SealedStore): NonNullable<MemoryIndexHost["replacedSaid"]> => {
      const made = new RemovedNotes({ checkpoints: store.checkpoints, transcript: store.transcript }, REPLACED_NOTES_KEY);
      replaced = made;
      return () => made.unsaid();
    };
    await withDesk(
      async ({ store, desk }) => {
        const first = await say(store, "my mum's name is TMNZW5WRosa", T0);
        await store.transcript.commit({ from: "sylo", text: "Saved note #19.", messageId: "m-saved" }, T0 + 1);
        await say(store, "sorry, her name is TMNZW5WRita, not TMNZW5WRosa", T0 + 2);
        await store.transcript.commit({ from: "sylo", text: 'Note #19 now says: "my mum\'s name is TMNZW5WRita".', messageId: "m-says" }, T0 + 3);
        await desk.run();
        const ask = (leaveOutReplaced: boolean) =>
          desk.search({
            query: "my mum's name TMNZW5WRosa",
            sources: "chats",
            limit: 6,
            readsSensitive: true,
            ...(leaveOutReplaced ? { leaveOutReplaced } : {}),
          });
        const note = await store.notes.add("my mum's name is TMNZW5WRita", T0 + 2, { outside: false });
        expect(await replaced?.removed([{ id: note.id, seqs: [first] }], T0 + 3)).toBe(true);
        const excerpts = async (leaveOutReplaced: boolean) => (await ask(leaveOutReplaced)).chats.map((hit) => hit.excerpt);
        // Left out: the turn that said Rosa and its reply; the correction's own turn stays.
        expect(await excerpts(true)).not.toContain("my mum's name is TMNZW5WRosa");
        expect(await excerpts(true)).not.toContain("Saved note #19.");
        // Asked about the past, or outside lab (no flag), the history is found as it always was.
        expect(await excerpts(false)).toContain("my mum's name is TMNZW5WRosa");
      },
      { replacedSaid },
    );
  });

  it("takes nothing new in with remember off, and shows nothing while the setting can't be read", async () => {
    const off = { state: "set" as const, keeping: { remember: false, say: true, leaveOut: [], at: T0, version: 1 } };
    await withDesk(
      async ({ store, desk, embedder }) => {
        await say(store, "we adopted a beagle from the shelter in June", T0);
        await desk.run();
        expect(embedder.calls).toBe(0);
        expect(store.memoryIndex.counts().messages).toBe(0);
      },
      { keeping: async () => off },
    );
    await withDesk(
      async ({ desk }) => {
        await expect(desk.search({ query: "anything", sources: "chats", limit: 6, readsSensitive: false })).rejects.toBeInstanceOf(SealedStoreLocked);
      },
      { keeping: async () => ({ state: "unavailable" as const, version: 3 }) },
    );
  });

  it("is refused without keys", async () => {
    await withDesk(async ({ desk, sealer }) => {
      sealer.lock();
      await expect(desk.search({ query: "anything", sources: "all", limit: 6, readsSensitive: false })).rejects.toBeInstanceOf(SealedStoreLocked);
    });
  });
});

describe("what a search opens", () => {
  it("opens each row once however many searches there are, and none again when a search comes after the alarm warmed them", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      for (const [at, text] of [
        "we adopted a beagle from the shelter in June",
        "the quarterly deck is due on Friday morning",
        "my sibling lives in Denver",
      ].entries()) {
        await say(store, text, T0 + at);
      }
      await desk.run();
      const search = () => desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false });
      const before = sealer.opens;
      // The three rows of the index, and the one message found, read for its words.
      expect((await search()).chats).toHaveLength(1);
      expect(sealer.opens - before).toBe(3 + 1);
      await search();
      await search();
      expect(sealer.opens - before).toBe(3 + 3);
      desk.forget();
      desk.wake();
      await desk.alarm();
      const warmed = sealer.opens;
      expect((await search()).chats).toHaveLength(1);
      expect(sealer.opens - warmed).toBe(1);
    });
  });

  it("drops what it held of a deleted message and opens only a new one", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      const beagle = await say(store, "we adopted a beagle from the shelter in June", T0);
      await say(store, "my sibling lives in Denver", T0 + 1);
      await desk.run();
      const search = () => desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false });
      await search();
      await store.transcript.deleteMessage(beagle, T0 + 10);
      const opens = sealer.opens;
      expect((await search()).chats).toEqual([]);
      expect(sealer.opens).toBe(opens);
      await say(store, "the new office is on Lamar boulevard downtown", T0 + 20);
      await desk.run();
      const afterPass = sealer.opens;
      await search();
      expect(sealer.opens - afterPass).toBe(1);
    });
  });
});

describe("recall for a turn", () => {
  it("gives how near a message is to each note asked about, and none without a model or while the notes have no vectors", async () => {
    await withDesk(async ({ store, desk, embedder }) => {
      const beagle = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      const taxes = await store.notes.add("The tax return is due in April", T0 + 1, { outside: false });
      expect(await desk.recallCosines("what pet do they have", new Set([beagle.id, taxes.id]))).toBeUndefined();
      await desk.run();
      const near = await desk.recallCosines("which pet do they have", new Set([beagle.id, taxes.id]));
      expect(near?.size).toBe(2);
      expect(near?.get(beagle.id) ?? 0).toBeGreaterThan(near?.get(taxes.id) ?? 1);
      expect([...((await desk.recallCosines("which pet do they have", new Set([taxes.id])))?.keys() ?? [])]).toEqual([taxes.id]);
      embedder.failing = true;
      expect(await desk.recallCosines("which pet do they have", new Set([beagle.id]))).toBeUndefined();
    });
  });

  it("embeds no turn message that has nothing to recall by, unlike a search query", async () => {
    await withDesk(async ({ store, desk, embedder }) => {
      const beagle = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await desk.run();
      const before = embedder.calls;
      expect(await desk.recallCosines("ok", new Set([beagle.id]))).toBeUndefined();
      expect(await desk.recallCosines("thanks!", new Set([beagle.id]))).toBeUndefined();
      expect(embedder.calls).toBe(before);
    });
  });

  it("gives none without keys", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      const beagle = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await desk.run();
      sealer.lock();
      expect(await desk.recallCosines("which pet do they have", new Set([beagle.id]))).toBeUndefined();
    });
  });
});

describe("related facts", () => {
  it("names the notes nearest a message, never a sensitive one, and none without keys", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      const beagle = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await store.notes.add("The tax return is due in April", T0 + 1, { outside: false });
      await store.notes.add("Takes a thyroid medicine every morning for the beagle", T0 + 2, { outside: false, sensitive: true });
      await desk.run();
      const related = await desk.relatedFactIds("which pet do they have", 2);
      // Only what is near enough: the tax note is not, and the sensitive one is never named.
      expect(related).toEqual([beagle.id]);
      expect(await desk.relatedFactIds("thyroid medicine", 5)).toEqual([]);
      sealer.lock();
      expect(await desk.relatedFactIds("which pet do they have", 2)).toEqual([]);
    });
  });
});

describe("notes near a fact in meaning", () => {
  it("names the live notes within the restated-fact band of some words, never a sensitive or archived one or a stale vector, and throws without keys", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      const locker = await store.notes.add("Their pool locker A1234", T0, { outside: false });
      await store.notes.add("The tax return is due in April", T0 + 1, { outside: false });
      const hidden = await store.notes.add("Their pool locker 9981", T0 + 2, { outside: false, sensitive: true });
      await desk.run();
      const near = await desk.nearNotes("Their pool locker B77", false, 5);
      expect(near.map((note) => note.id)).toEqual([locker.id]);
      expect((await desk.nearNotes("Their pool locker B77", true, 5)).map((note) => note.id)).toContain(hidden.id);
      await store.notes.edit(locker.id, locker.version, { faded: true }, T0 + 3, "sylo");
      expect(await desk.nearNotes("Their pool locker B77", false, 5)).toEqual([]);
      sealer.lock();
      await expect(desk.nearNotes("Their pool locker B77", false, 5)).rejects.toThrow();
    });
  });
});

describe("notes scored by meaning for the keeper", () => {
  it("sorts by cosine, leaves out a note whose vector is of old words, and hides a sensitive note unless asked", async () => {
    await withDesk(async ({ store, desk }) => {
      const locker = await store.notes.add("Their pool locker 9981", T0, { outside: false });
      const tax = await store.notes.add("The tax return is due in April", T0 + 1, { outside: false });
      const hidden = await store.notes.add("Their pool locker 9981 code", T0 + 2, { outside: false, sensitive: true });
      await desk.run();
      const scored = await desk.nearScored("Their pool locker 9981", true, 5);
      expect(scored.map((each) => each.id)).toContain(locker.id);
      expect(scored.map((each) => each.id)).toContain(hidden.id);
      expect(scored.map((each) => each.cosine)).toEqual([...scored.map((each) => each.cosine)].sort((a, b) => b - a));
      expect(scored[0]?.id).toBe(locker.id);
      expect((await desk.nearScored("Their pool locker 9981", false, 5)).map((each) => each.id)).not.toContain(hidden.id);
      await store.notes.edit(tax.id, tax.version, { text: "The tax return is due in May" }, T0 + 3, "sylo");
      expect((await desk.nearScored("tax return", false, 5)).map((each) => each.id)).not.toContain(tax.id);
    });
  });

  it("is empty when the model is too slow or there are no keys, and never throws", async () => {
    const hanging = new HangingEmbedder();
    await withDesk(
      async ({ store, desk, sealer }) => {
        await store.notes.add("Their pool locker 9981", T0, { outside: false });
        expect(await desk.nearScored("Their pool locker", false, 5)).toEqual([]);
        expect(hanging.signalled).toBe(true);
        sealer.lock();
        expect(await desk.nearScored("Their pool locker", false, 5)).toEqual([]);
      },
      { embedder: () => hanging },
    );
  });
});

describe("similar facts", () => {
  it("names the facts nearest one in meaning, best first, never itself, and none without keys", async () => {
    await withDesk(async ({ store, desk, sealer }) => {
      const beagle = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      const puppy = await store.notes.add("The puppy is a beagle", T0 + 1, { outside: false });
      const tax = await store.notes.add("The tax return is due in April", T0 + 2, { outside: false });
      await desk.run();
      const all = new Set([beagle.id, puppy.id, tax.id]);
      expect(desk.similar(puppy.id, all, 2)).toEqual([beagle.id, tax.id]);
      expect(desk.similar(puppy.id, all, 1)).toEqual([beagle.id]);
      expect(desk.similar(puppy.id, new Set([puppy.id, tax.id]), 5)).toEqual([tax.id]);
      expect(desk.similar(9999, all, 5)).toEqual([]);
      sealer.lock();
      expect(desk.similar(puppy.id, all, 2)).toEqual([]);
    });
  });
});

describe("a row that will not open", () => {
  it("is skipped, as one moved to another message's place is, and the rest are still found", async () => {
    await withDesk(
      async ({ store, desk, storage }) => {
        const dog = await say(store, "we adopted a beagle from the shelter in June", T0);
        const sister = await say(store, "my sibling lives in Denver and works at a brewery", T0 + 1);
        await say(store, "booked Osteria Lupo for dinner on Saturday", T0 + 2);
        await desk.run();
        // The two rows swap places: each is sealed for the other's message and so opens for neither.
        const [a, b] = [dog, sister].map((seq) => storage.sql.exec("SELECT record, sealed FROM memory_messages WHERE seq = ?", seq).one());
        storage.sql.exec("UPDATE memory_messages SET record = ?, sealed = ? WHERE seq = ?", b?.record as string, b?.sealed as ArrayBuffer, dog);
        storage.sql.exec("UPDATE memory_messages SET record = ?, sealed = ? WHERE seq = ?", a?.record as string, a?.sealed as ArrayBuffer, sister);
        desk.forget();
        const found = await desk.search({ query: "where is the dinner booked", sources: "chats", limit: 6, readsSensitive: false });
        expect(found.chats.map((hit) => hit.excerpt)).toEqual(["booked Osteria Lupo for dinner on Saturday"]);
        const moved = await desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false });
        expect(moved.chats).toEqual([]);
      },
      { sealer: () => new BindingSealer() },
    );
  });

  it("a damaged row costs one message, not every search", async () => {
    await withDesk(
      async ({ store, desk, storage, sealer }) => {
        const dog = await say(store, "we adopted a beagle from the shelter in June", T0);
        await say(store, "my sibling lives in Denver and works at a brewery", T0 + 1);
        await desk.run();
        storage.sql.exec("UPDATE memory_messages SET sealed = ? WHERE seq = ?", new Uint8Array(500).buffer, dog);
        desk.forget();
        const found = await desk.search({ query: "where is my sister", sources: "chats", limit: 6, readsSensitive: false });
        expect(found.chats).toHaveLength(1);
        // It is not tried again while the keys last.
        const opens = await sealer.countedAsync(() => desk.search({ query: "where is my sister", sources: "chats", limit: 6, readsSensitive: false }));
        expect(opens).toBeLessThanOrEqual(2);
      },
      { sealer: () => new BindingSealer() },
    );
  });
});

describe("what a piece of work may search", () => {
  it("is the person's own conversation for chats, and notes alone for anything an outside event started", () => {
    expect(sourcesFor("all", true)).toBe("all");
    expect(sourcesFor("chats", true)).toBe("chats");
    expect(sourcesFor("all", false)).toBe("notes");
    expect(sourcesFor("notes", false)).toBe("notes");
    expect(sourcesFor("chats", false)).toBeUndefined();
  });
});

describe("forgetting", () => {
  it("a note forgotten leaves nothing held of it, even when asked about by its old id", async () => {
    await withDesk(async ({ store, desk }) => {
      const note = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await desk.run();
      expect((await desk.recallCosines("which pet do they have", new Set([note.id])))?.size).toBe(1);
      await store.notes.remove({ ids: [note.id] }, T0 + 10);
      expect(await desk.recallCosines("which pet do they have", new Set([note.id]))).toBeUndefined();
    });
  });

  it("a search is not sent to be embedded while the setting for what is kept cannot be read", async () => {
    await withDesk(
      async ({ desk, embedder }) => {
        await expect(desk.search({ query: "anything at all", sources: "all", limit: 6, readsSensitive: false })).rejects.toBeInstanceOf(SealedStoreLocked);
        expect(embedder.calls).toBe(0);
      },
      { keeping: async () => ({ state: "unavailable" as const, version: 3 }) },
    );
  });

  it("a note forgotten while its words are being embedded gets no vector back", async () => {
    const gated = new GatedEmbedder();
    let due = false;
    await withDesk(
      async ({ store, desk, storage }) => {
        const note = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
        const pass = desk.run();
        await gated.started;
        await store.notes.remove({ ids: [note.id] }, T0 + 10);
        // The pass stops after this call, so the row it filed (or did not) is what is looked at.
        gated.release();
        due = true;
        await pass;
        expect(rows(storage, "memory_notes")).toBe(0);
      },
      { embedder: () => gated, yielding: () => due },
    );
  });

  it("a note edited while its old words are being embedded keeps none of them, and is embedded again from the new ones", async () => {
    const gated = new GatedEmbedder();
    let due = false;
    await withDesk(
      async ({ store, desk, storage }) => {
        const note = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
        const pass = desk.run();
        await gated.started;
        const edited = await store.notes.edit(note.id, note.version, { text: "Their cat is a tabby named Mittens" }, T0 + 10, "you");
        // The pass stops after this call, so the row it filed (or did not) is what is looked at.
        gated.release();
        due = true;
        await pass;
        expect(rows(storage, "memory_notes")).toBe(0);
        due = false;
        await desk.run();
        expect(rows(storage, "memory_notes")).toBe(1);
        expect(store.memoryIndex.noteVersions().get(note.id)).toBe(edited.outcome === "done" ? edited.note.version : -1);
      },
      { embedder: () => gated, yielding: () => due },
    );
  });

  it("a deleted message leaves no row and is never found", async () => {
    await withDesk(async ({ store, desk, storage }) => {
      const seq = await say(store, "we adopted a beagle from the shelter in June", T0);
      await say(store, "my sibling lives in Denver and works at a brewery", T0 + 1);
      await desk.run();
      expect(rows(storage, "memory_messages")).toBe(2);
      await store.transcript.deleteMessage(seq, T0 + 10);
      expect(rows(storage, "memory_messages")).toBe(1);
      expect((await desk.search({ query: "which pet do I have", sources: "chats", limit: 6, readsSensitive: false })).chats).toEqual([]);
    });
  });

  it("an erased thread leaves none of its rows", async () => {
    await withDesk(async ({ store, desk, storage }) => {
      await say(store, "we adopted a beagle from the shelter in June", T0, "side-1");
      await say(store, "my sibling lives in Denver and works at a brewery", T0 + 1);
      await desk.run();
      await store.transcript.erase("side-1", T0 + 10);
      expect(rows(storage, "memory_messages")).toBe(1);
    });
  });

  it("a removed note leaves no vector, and an edited one is embedded again", async () => {
    await withDesk(async ({ store, desk, storage, embedder }) => {
      const note = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await desk.run();
      expect(rows(storage, "memory_notes")).toBe(1);
      const before = embedder.texts;
      await store.notes.edit(note.id, note.version, { text: "Their dog is a beagle named Biscuit, adopted in June" }, T0 + 5, "you");
      // The old words are gone with the edit, not when the pass next comes.
      expect(rows(storage, "memory_notes")).toBe(0);
      // A note written says so (`soon`), and only then are the notes looked through.
      desk.soon();
      await desk.run();
      expect(embedder.texts).toBe(before + 1);
      await store.notes.remove({ ids: [note.id] }, T0 + 10);
      expect(rows(storage, "memory_notes")).toBe(0);
    });
  });
});

describe("a search of days", () => {
  const Day = 86_400_000;
  /** The 12th to the 14th of January 2027, in UTC: T0 is the morning of the 15th. */
  const range = { from: "2027-01-12", to: "2027-01-14", fromAt: T0 - 3 * Day - 8 * 3_600_000, beforeAt: T0 - Day - 8 * 3_600_000 };

  it("lists the notes said in the days, the best match first and the rest newest first, and counts what the days hold", async () => {
    await withDesk(async ({ store, desk }) => {
      await store.notes.add("Went for a long run by the river", T0, { outside: false, day: "2027-01-12" });
      await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false, day: "2027-01-13" });
      await store.notes.add("Had dinner at Osteria Lupo", T0, { outside: false, day: "2027-01-14" });
      await store.notes.add("Flew to Denver on United", T0, { outside: false, day: "2027-01-15" });
      await store.notes.add("Fixed the kitchen tap", T0, { outside: false, day: "2026-12-30" });
      // No day was ever given: it is read by when it was kept.
      await store.notes.add("Bought running socks", range.fromAt + 1000, { outside: false });
      await desk.run();
      const found = await desk.search({ query: "which pet do I have", sources: "notes", limit: 10, readsSensitive: false, range });
      expect(found.notes.map((note) => note.text)).toEqual([
        "Their dog is a beagle named Biscuit",
        "Had dinner at Osteria Lupo",
        "Went for a long run by the river",
        "Bought running socks",
      ]);
      expect(found.inRange).toEqual({ notes: 4, chats: 0 });
      const few = await desk.search({ query: "pet", sources: "notes", limit: 2, readsSensitive: false, range });
      expect(few.notes).toHaveLength(2);
      expect(few.inRange?.notes).toBe(4);
      const plain = await desk.search({ query: "which pet do I have", sources: "notes", limit: 10, readsSensitive: false });
      expect(plain.inRange).toBeUndefined();
    });
  });

  it("an open end takes everything on its side, and a sensitive note stays out where this work may not read it", async () => {
    await withDesk(async ({ store, desk }) => {
      await store.notes.add("Went for a long run by the river", T0, { outside: false, day: "2027-01-12" });
      await store.notes.add("Takes a medicine for a thyroid condition every morning", T0, { outside: false, sensitive: true, day: "2027-01-13" });
      await desk.run();
      const open = { fromAt: 0, beforeAt: Number.MAX_SAFE_INTEGER, to: "2027-01-13" };
      expect((await desk.search({ query: "run", sources: "notes", limit: 10, readsSensitive: false, range: open })).notes).toHaveLength(1);
      expect((await desk.search({ query: "run", sources: "notes", limit: 10, readsSensitive: true, range: open })).notes).toHaveLength(2);
    });
  });

  it("reads only the messages said in the days: the words first, then the person's own, newest first", async () => {
    await withDesk(async ({ store, desk }) => {
      await say(store, "we adopted a beagle from the shelter in June", range.fromAt - 5 * 3_600_000);
      const early = await say(store, "went for a long run by the river", range.fromAt + 3_600_000);
      const pet = await say(store, "our beagle got her shots at the vet", range.fromAt + Day);
      const last = await say(store, "dinner at the new place on Lamar", range.beforeAt - 3_600_000);
      await say(store, "flew to Denver on United", range.beforeAt + 3_600_000, "side-1");
      await desk.run();
      const found = await desk.search({ query: "which pet do I have", sources: "chats", limit: 10, readsSensitive: false, range });
      expect(found.chats.map((hit) => [hit.seq, hit.how])).toEqual([
        [pet, "meaning"],
        [last, "range"],
        [early, "range"],
      ]);
      expect(found.inRange).toEqual({ notes: 0, chats: 3 });
      const one = await desk.search({ query: "which pet do I have", sources: "chats", limit: 1, readsSensitive: false, range });
      expect(one.chats.map((hit) => hit.seq)).toEqual([pet]);
      expect(one.inRange?.chats).toBe(3);
    });
  });
});

describe("told notes (what your Sylo said)", () => {
  it("are found by a search, at most three in a list, and never by what the sweep compares a new fact with", async () => {
    // Break: told notes crowding the person's own facts out of a search, or reaching the sweep's look at what a message touches (it would file against them).
    await withDesk(async ({ store, desk }) => {
      const person = await store.notes.add("You love a quiet dinner out", T0, { outside: false });
      for (const [at, name] of ["Roscioli", "Armando", "Pierluigi", "Felice", "Cesare"].entries()) {
        await store.notes.add(`Suggested ${name} restaurant for dinner`, T0 + 1 + at, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
      }
      for (let pass = 0; pass < 4; pass += 1) {
        await desk.run();
      }
      const found = await desk.search({ query: "restaurant dinner", sources: "notes", limit: 6, readsSensitive: false, withTold: true });
      expect(found.notes.filter((note) => note.told !== undefined)).toHaveLength(3);
      expect(found.notes.map((note) => note.id)).toContain(person.id);
      // A reader that shows notes as the person's (a temporary chat's recall, a Hub app) asks without told notes and gets none.
      const plain = await desk.search({ query: "restaurant dinner", sources: "notes", limit: 6, readsSensitive: false });
      expect(plain.notes.map((note) => note.id)).toEqual([person.id]);
      expect(await desk.relatedFactIds("restaurant dinner", 10)).toEqual([person.id]);
    });
  });

  it("are offered to a message by meaning, only told ones, never a sensitive one", async () => {
    await withDesk(async ({ store, desk }) => {
      await store.notes.add("You love a quiet dinner out", T0, { outside: false });
      await store.notes.add("Suggested Roscioli restaurant for dinner", T0 + 1, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
      await store.notes.add("Suggested Armando restaurant for dinner", T0 + 2, {
        outside: true,
        by: "import",
        from: "chatgpt",
        told: "suggested",
        sensitive: true,
      });
      for (let pass = 0; pass < 4; pass += 1) {
        await desk.run();
      }
      const near = await desk.toldNear("what was the restaurant you suggested", 3);
      expect(near.map((note) => note.text)).toEqual(["Suggested Roscioli restaurant for dinner"]);
    });
  });

  it("offers told notes on a desk new to them (after a wake), from the notes as they are", async () => {
    // Break: whether any told note is kept held only in memory, so a Sylo that slept between the import and the question never offers one.
    await withDesk(async ({ store, desk }) => {
      await store.notes.add("Suggested Roscioli restaurant for dinner", T0, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
      for (let pass = 0; pass < 4; pass += 1) {
        await desk.run();
      }
      desk.forget();
      expect((await desk.toldNear("what was the restaurant you suggested", 3)).map((note) => note.text)).toEqual(["Suggested Roscioli restaurant for dinner"]);
    });
  });

  it("asks the provider nothing for told notes where none is kept, and takes recall's vector of the same message where some are", async () => {
    // Break: every message making a second embedding call before the turn (and spending the day's query budget twice), told notes or none.
    await withDesk(async ({ store, desk, embedder }) => {
      const person = await store.notes.add("You love a quiet dinner out", T0, { outside: false });
      await desk.run();
      const before = embedder.calls;
      expect(await desk.toldNear("what was the restaurant you suggested", 3)).toEqual([]);
      expect(embedder.calls).toBe(before);
      await store.notes.add("Suggested Roscioli restaurant for dinner", T0 + 1, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
      // A note kept is told to the index (the desk's telling, `notes.ts`), which takes it in on its next pass.
      desk.soon();
      for (let pass = 0; pass < 4; pass += 1) {
        await desk.run();
      }
      await desk.recallCosines("what was the restaurant you suggested", new Set([person.id]));
      const recalled = embedder.calls;
      expect((await desk.toldNear("what was the restaurant you suggested", 3)).map((note) => note.text)).toEqual(["Suggested Roscioli restaurant for dinner"]);
      expect(embedder.calls).toBe(recalled);
    });
  });
});
