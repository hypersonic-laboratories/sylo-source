// The person's own settings (pillar 8), each held at its one boundary in the files that keep and recall notes: "Remember new things" off writes no note,
// a topic they left out is neither kept nor recalled, and a sensitive note is read only by work whose mark allows it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import { fixedClock, memoryNotes, recordingCards } from "@sylo/cli/testing";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import type { KeepingRead } from "@sylo/loop/store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { doContext } from "./cli/context.ts";
import { MemoryIndexDesk, type MemoryIndexHost } from "./memory-index-desk.ts";
import type { Embedded, Embedder } from "./model/embed.ts";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { CountingSealer } from "./test-sealer.ts";

const T0 = 1_800_000_000_000;
const setting = (remember: boolean, leaveOut: readonly string[] = []): (() => Promise<KeepingRead>) => {
  return async () => ({ state: "set", keeping: { remember, say: true, leaveOut, at: 1, version: 1 } });
};
const notesOf = (keeping: () => Promise<KeepingRead>) => {
  const store = memoryNotes();
  const context = doContext({ notesPages: undefined, keeping, store: { notes: store }, cards: recordingCards(), clock: fixedClock(T0) });
  return { store, notes: context.store.notes };
};

describe("the person's own settings, where notes are written", () => {
  it("with Remember new things off, no note is written, with or without a topic or a subject", async () => {
    const { store, notes } = notesOf(setting(false));
    for (const add of [
      () => notes.add("Dentist on Friday", T0),
      () => notes.add("Dentist on Friday", T0, { topic: "Home" }),
      () => notes.add("Dentist on Friday", T0, { about: [{ name: "Ana", kind: "person" }] }),
    ]) {
      await expect(add()).rejects.toBeInstanceOf(CommandError);
    }
    expect(await store.list({ limit: 10, offset: 0 })).toEqual([]);
  });

  it("a topic they left out is not kept, whether it is in the words, the label or a subject's name; other words are", async () => {
    const { store, notes } = notesOf(setting(true, ["health"]));
    for (const add of [
      () => notes.add("Her HEALTH insurance renews in May", T0),
      () => notes.add("Saw the doctor", T0, { topic: "Health" }),
      () => notes.add("Renews in May", T0, { about: [{ name: "Health insurance", kind: "concept" }] }),
    ]) {
      await expect(add()).rejects.toBeInstanceOf(CommandError);
    }
    expect(await store.list({ limit: 10, offset: 0 })).toEqual([]);
    expect(await notes.add("Likes tea", T0)).toMatchObject({ text: "Likes tea" });
  });
});

/** A model that points every text the same way: nothing here tests meaning, only what the setting lets through. */
class FlatEmbedder implements Embedder {
  model = "fake/embedding";
  async embed(texts: readonly string[]): Promise<Embedded> {
    const vectors = texts.map(() => {
      const vector = new Float32Array(INDEX_DIM);
      vector[0] = 1;
      return vector;
    });
    return { vectors, tokens: texts.length, costUsd: 0 };
  }
}

async function withDesk(keeping: MemoryIndexHost["keeping"], use: (setup: { store: SealedStore; desk: MemoryIndexDesk }) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const sealer = new CountingSealer();
    const store = new SealedStore(state.storage, sealer);
    let now = T0 + 3_600_000;
    const desk = new MemoryIndexDesk({
      storage: state.storage,
      index: store.memoryIndex,
      transcript: store.transcript,
      notes: store.notes,
      embedder: () => new FlatEmbedder(),
      ready: () => sealer.unlocked,
      turning: () => false,
      serialize: (task) => task(),
      keeping,
      wakeAt: () => undefined,
      keepAlive: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => (now += 1),
      log: () => undefined,
    });
    await use({ store, desk });
  });
}

describe("the person's own settings, where notes are recalled", () => {
  it("a topic they left out is not recalled, and a sensitive note is read only where its mark allows", async () => {
    await withDesk(setting(true, ["Denver"]), async ({ store, desk }) => {
      await store.notes.add("Their sibling lives in Denver", T0, { outside: false });
      await store.notes.add("Their dog is a beagle", T0 + 1, { outside: false });
      await store.notes.add("Takes a medicine for a thyroid condition", T0 + 2, { outside: false, sensitive: true });
      await desk.run();
      const may = await desk.search({ query: "their", sources: "notes", limit: 10, readsSensitive: true });
      const texts = may.notes.map((note) => note.text);
      expect(texts).not.toContain("Their sibling lives in Denver");
      expect(texts).toContain("Their dog is a beagle");
      expect(texts).toContain("Takes a medicine for a thyroid condition");
      const barred = await desk.search({ query: "their", sources: "notes", limit: 10, readsSensitive: false });
      expect(barred.notes.map((note) => note.text)).toEqual(["Their dog is a beagle"]);
    });
  });
});
