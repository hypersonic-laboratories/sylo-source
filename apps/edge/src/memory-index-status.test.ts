// What the index has still to take in, as the bench's dev route asks it (`MemoryIndexDesk.status`), and the index of a dev user's plaintext Sylo
// (`plainMemoryIndex`), which a local bench run needs to search by meaning as an account's Sylo does.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { describe, expect, it } from "vitest";
import { devMemoryIndexOn, EMBED_CALLS_A_DAY, MemoryIndexDesk, type MemoryIndexHost } from "./memory-index-desk.ts";
import { plainMemoryIndex } from "./memory-index-store.ts";
import type { Embedded, Embedder } from "./model/embed.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const T0 = 1_800_000_000_000;
const GROUPS = [["dog", "beagle", "puppy", "pet"]];

/** A stand-in for the model: words of one group point the same way, any other word its own way. */
class FakeEmbedder implements Embedder {
  model = "fake/embedding";
  calls = 0;

  async embed(texts: readonly string[]): Promise<Embedded> {
    this.calls += 1;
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

interface Rig {
  readonly store: PlainStore;
  readonly desk: MemoryIndexDesk;
  readonly storage: DurableObjectStorage;
  readonly wakes: number[];
  readonly logged: { readonly event: string; readonly fields: Record<string, unknown> }[];
}

let users = 0;

/** A dev user's plaintext store with the plain index under a desk, as a local Sylo with `DEV_MEMORY_INDEX` has it. */
async function withPlainDesk(use: (rig: Rig) => Promise<void>, over: Partial<Pick<MemoryIndexHost, "embedder" | "keeping">> = {}): Promise<void> {
  users += 1;
  await runInDurableObject(syloStub(env, `index-status-${users}`), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const embedder = new FakeEmbedder();
    const wakes: number[] = [];
    const logged: Rig["logged"][number][] = [];
    let now = T0 + 3_600_000;
    const host: MemoryIndexHost = {
      storage: state.storage,
      index: plainMemoryIndex(state.storage),
      transcript: store.transcript,
      notes: store.notes,
      embedder: over.embedder ?? (() => embedder),
      ready: () => true,
      turning: () => false,
      serialize: (task) => task(),
      keeping: over.keeping ?? (async () => ({ state: "default" as const })),
      wakeAt: (at) => void wakes.push(at),
      keepAlive: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => (now += 1),
      log: (event, fields) => void logged.push({ event, fields }),
    };
    await use({ store, desk: new MemoryIndexDesk(host), storage: state.storage, wakes, logged });
  });
}

async function say(store: PlainStore, text: string, at: number): Promise<number> {
  const stored = await store.transcript.admit({ from: "person", text, clientMessageId: `c-${at}` }, at);
  return stored.message.seq;
}

describe("a dev user's plaintext Sylo", () => {
  // Breaks if a plain store gets no index (the bench's local runs then search by words alone) or its rows can't be made over a transcript that seals nothing.
  it("takes its messages and notes into the plain index and finds a message by meaning, in other words than it said", async () => {
    await withPlainDesk(async ({ store, desk }) => {
      await store.notes.add("Their sister lives in Denver", T0, { outside: false });
      const seq = await say(store, "we adopted a beagle last week", T0 + 1);
      desk.soon();
      await desk.run();
      const found = await desk.search({ query: "puppy", sources: "chats", limit: 5, readsSensitive: true });
      expect(found.wordsOnly).toBe(false);
      expect(found.chats.map((hit) => hit.seq)).toEqual([seq]);
      expect(found.behind).toBe(false);
    });
  });

  // Breaks if the switch reads anything but `1`, or turns the plain index on outside a local deployment.
  it("has the index only where the switch is 1 and the deployment is local", () => {
    expect(devMemoryIndexOn({ DEV_MEMORY_INDEX: "1" }, "local")).toBe(true);
    expect(devMemoryIndexOn({ DEV_MEMORY_INDEX: "1" }, "staging")).toBe(false);
    expect(devMemoryIndexOn({ DEV_MEMORY_INDEX: "1" }, "production")).toBe(false);
    expect(devMemoryIndexOn({ DEV_MEMORY_INDEX: "true" }, "local")).toBe(false);
    expect(devMemoryIndexOn({}, "local")).toBe(false);
  });
});

describe("what the index has still to take in", () => {
  // Breaks if the status counts nothing waiting, or counts what a pass already took in.
  it("counts the notes and the messages not yet taken in, and none once a pass has run", async () => {
    await withPlainDesk(async ({ store, desk }) => {
      await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await store.notes.add("Their sister lives in Denver", T0 + 1, { outside: false });
      await say(store, "we went to the lake today", T0 + 2);
      expect(await desk.status()).toEqual({ pendingNotes: 2, pendingMessages: 1, off: false, dayLimited: false });
      await desk.run();
      expect(await desk.status()).toEqual({ pendingNotes: 0, pendingMessages: 0, off: false, dayLimited: false });
    });
  });

  // Breaks if asking leaves the pass waiting for a message to make it due: an import writes notes and no message, so nothing would wake it.
  it("makes the pass due when asked, so an import's notes are taken in without a message after them", async () => {
    await withPlainDesk(async ({ store, desk, wakes }) => {
      await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      expect(wakes).toEqual([]);
      await desk.status();
      expect(wakes).toHaveLength(1);
    });
  });

  // Breaks if a wait that can never end (no model to embed with, remembering off, the day's room spent) is not told apart from one still going.
  it("says when no pass will run: no model, remembering off, or the day's room spent", async () => {
    await withPlainDesk(
      async ({ store, desk }) => {
        await store.notes.add("Their dog is a beagle", T0, { outside: false });
        expect(await desk.status()).toMatchObject({ pendingNotes: 1, off: true, dayLimited: false });
      },
      { embedder: () => undefined },
    );
    await withPlainDesk(
      async ({ desk }) => {
        expect(await desk.status()).toMatchObject({ off: true });
      },
      { keeping: async () => ({ state: "set" as const, keeping: { remember: false, say: true, leaveOut: [], at: T0, version: 1 } }) },
    );
    await withPlainDesk(async ({ store, desk, storage }) => {
      await store.notes.add("Their dog is a beagle", T0, { outside: false });
      storage.kv.put("memory-index.day", { day: new Date(T0 + 3_600_000).toISOString().slice(0, 10), calls: EMBED_CALLS_A_DAY, usd: 0, queries: 0 });
      expect(await desk.status()).toMatchObject({ pendingNotes: 1, off: false, dayLimited: true });
    });
  });
});

describe("what a search logs", () => {
  // Breaks if the search's log line stops naming the notes it returned, by id alone.
  it("names the ids of the notes it returned, numbers only", async () => {
    await withPlainDesk(async ({ store, desk, logged }) => {
      const beagle = await store.notes.add("Their dog is a beagle named Biscuit", T0, { outside: false });
      await store.notes.add("Their sister lives in Denver", T0 + 1, { outside: false });
      desk.soon();
      await desk.run();
      await desk.search({ query: "puppy", sources: "notes", limit: 5, readsSensitive: true });
      const line = logged.find((each) => each.event === "memoryIndex.search");
      expect(line?.fields.ids).toBe(String(beagle.id));
      expect(JSON.stringify(line)).not.toContain("Biscuit");
    });
  });
});
