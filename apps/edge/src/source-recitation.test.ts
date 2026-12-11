// The recitation of the notes on the one shared conversation source (rules 370, 787): the operator's switch, what a dry pass counts and logs, where
// each kind of note goes, that it is done once per store, and that no word, id or time reaches the log. Against a real store, in workerd.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Source } from "@sylo/loop/sources";
import { SEED_SOURCE } from "@sylo/mepedia/seed";
import { describe, expect, it } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { type RecitationHost, SourceRecitation } from "./source-recitation.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const MINUTE = 60_000;
const SENT = 1_000_000;

interface Rig {
  readonly store: PlainStore;
  readonly recitation: SourceRecitation;
  readonly logs: string[];
  readonly kept: Map<string, unknown>;
  readonly told: { count: number };
  readonly seedNote: number;
  readonly messageNote: number;
  readonly ownNote: number;
  readonly asked: number;
  readonly hold: { before?: () => Promise<void> };
  ready: boolean;
}

/** A store with a message of the person's, three notes on the shared source (one the message says, one nothing says, one the seed made). */
async function withRig(use: (rig: Rig) => Promise<void>, over: Partial<RecitationHost> = {}, tapped?: "own" | "outside"): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`recite-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const asked = await store.transcript.admit(
      { from: "person", text: "My friend Ana moved to Lisbon", clientMessageId: "p-1", ...(tapped === undefined ? {} : { tapped }) },
      SENT,
    );
    const messageNote = await store.notes.add("Ana moved to Lisbon", SENT + 2 * MINUTE, { outside: false });
    const ownNote = await store.notes.add("Rex likes the beach", SENT + 5 * 60 * MINUTE, { outside: false });
    const seedNote = await store.notes.add("You are the owner of this Sylo", SENT + 6 * 60 * MINUTE, { outside: false });
    const kept = new Map<string, unknown>([["mepedia.seed.made", { you: { name: seedNote.id }, sylo: {}, guide: {}, pages: [] }]]);
    const logs: string[] = [];
    const told = { count: 0 };
    const rig = { ready: true } as { ready: boolean } & Partial<Rig>;
    const hold: Rig["hold"] = {};
    let steps = 0;
    const host: RecitationHost = {
      notes: store.notes,
      sources: store.sources,
      transcript: store.transcript,
      kept: { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) },
      marker: () => "store-a",
      now: () => SENT + 10 * 60 * MINUTE,
      // the first step is the plan; a test may do something between it and the first chunk
      serialize: async (task) => {
        steps += 1;
        if (steps === 2) {
          await hold.before?.();
        }
        return task();
      },
      told: async () => {
        told.count += 1;
      },
      ready: () => rig.ready,
      log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
      failed: (error) => {
        throw error;
      },
      ...over,
    };
    Object.assign(rig, {
      store,
      recitation: new SourceRecitation(host),
      logs,
      kept,
      told,
      seedNote: seedNote.id,
      messageNote: messageNote.id,
      ownNote: ownNote.id,
      asked: asked.message.seq,
      hold,
    });
    await use(rig as Rig);
  });
}

async function citedBy(rig: Rig, id: number): Promise<Source> {
  const note = (await rig.store.notes.list({ limit: 20 })).find((each) => each.id === id);
  const ref = note?.sources?.[0];
  const source = ref === undefined ? undefined : await rig.store.sources.get(ref.source);
  if (source === undefined) {
    throw new Error("the note cites no source");
  }
  return source;
}

describe("the source recitation", () => {
  it("does nothing unless the operator asked, and nothing while no keys are held", async () => {
    await withRig(async (rig) => {
      await rig.recitation.wake(undefined);
      await rig.recitation.wake("yes");
      rig.ready = false;
      await rig.recitation.wake("apply");
      expect(rig.logs).toEqual([]);
      expect((await citedBy(rig, rig.messageNote)).kind).toBe("conversation");
      expect(rig.kept.has("sources.recited")).toBe(false);
    });
  });

  it("counts in a dry pass and changes nothing, logging counts alone", async () => {
    await withRig(async (rig) => {
      const before = await rig.store.sources.count();
      await rig.recitation.wake("dry");
      await rig.recitation.wake("dry");
      expect(rig.logs).toHaveLength(2);
      expect(JSON.parse(rig.logs[0] as string)).toMatchObject({
        event: "sources.recite",
        dry: 1,
        notes: 3,
        toMessage: 1,
        toSeed: 1,
        toOwn: 1,
        sources: 0,
        removed: 0,
      });
      expect(await rig.store.sources.count()).toBe(before);
      expect((await citedBy(rig, rig.messageNote)).key).toBeUndefined();
      expect(rig.kept.has("sources.recited")).toBe(false);
      expect(rig.told.count).toBe(0);
      // no word of a note or a message, and no id or time, is in what was logged
      const all = rig.logs.join("\n");
      for (const secret of ["Ana", "Lisbon", "Rex", "beach", String(SENT)]) {
        expect(all).not.toContain(secret);
      }
    });
  });

  it("applies once: a note goes to the message it was learned from, the seed's to its document, the rest to a source of their own; then it is done", async () => {
    await withRig(async (rig) => {
      const shared = (await citedBy(rig, rig.messageNote)).source;
      await rig.recitation.wake("apply");
      expect(JSON.parse(rig.logs[0] as string)).toMatchObject({ dry: 0, notes: 3, toMessage: 1, toSeed: 1, toOwn: 1, sources: 3, removed: 1, full: 0 });
      expect(await citedBy(rig, rig.messageNote)).toMatchObject({ kind: "message", at: SENT, anchor: { seq: rig.asked } });
      expect(await citedBy(rig, rig.seedNote)).toMatchObject({ kind: "document", key: SEED_SOURCE.key });
      expect(await citedBy(rig, rig.ownNote)).toMatchObject({ kind: "conversation", at: SENT + 5 * 60 * MINUTE });
      expect((await citedBy(rig, rig.ownNote)).key).toBeDefined();
      expect(await rig.store.sources.get(shared)).toBeUndefined();
      expect(rig.kept.get("sources.recited")).toBe("store-a");
      expect(rig.told.count).toBe(1);
      // a second wake, in either mode that applies, finds the store done; a pass of its own finds no note on a shared source
      const count = await rig.store.sources.count();
      await rig.recitation.wake("apply");
      expect(rig.logs).toHaveLength(1);
      expect(await rig.recitation.run("apply")).toMatchObject({ notes: 0, toMessage: 0, toSeed: 0, toOwn: 0, sources: 0, removed: 0 });
      expect(await rig.store.sources.count()).toBe(count);
      const all = rig.logs.join("\n");
      expect(all).not.toContain("Ana");
      expect(all).not.toContain(String(SENT));
    });
  });

  it("does not give a note to a message that was a tap on a quick reply: a label Sylo offered is not words the person said", async () => {
    for (const tapped of ["own", "outside"] as const) {
      await withRig(
        async (rig) => {
          await rig.recitation.wake("apply");
          expect(JSON.parse(rig.logs[0] as string)).toMatchObject({ toMessage: 0, toOwn: 2 });
          expect(await citedBy(rig, rig.messageNote)).toMatchObject({ kind: "conversation" });
        },
        {},
        tapped,
      );
    }
  });

  it("does not run again for a store whose marker it has already written, and runs for a store with another", async () => {
    await withRig(async (rig) => {
      rig.kept.set("sources.recited", "another-store");
      await rig.recitation.wake("apply");
      expect(rig.logs).toHaveLength(1);
    });
  });

  it("keeps a citation added between the plan and the move, and sends a note in a script it cannot read, or one a message barely touches, to a source of its own", async () => {
    await withRig(async (rig) => {
      await rig.store.transcript.admit({ from: "person", text: "Find me a dentist", clientMessageId: "p-2" }, SENT + 4 * 60 * MINUTE);
      const task = await rig.store.notes.add("Booked a dentist for Friday", SENT + 4 * 60 * MINUTE + MINUTE, { outside: false });
      const korean = await rig.store.notes.add("항공편을 찾았다", SENT + 4 * 60 * MINUTE + 2 * MINUTE, { outside: false });
      await rig.store.sources.adopt([{ source: "extra00000000000000000", kind: "document", at: 1, version: 1, state: "kept" }]);
      rig.hold.before = async () => {
        const now = (await rig.store.notes.list({ limit: 20 })).find((note) => note.id === rig.messageNote);
        await rig.store.notes.edit(
          rig.messageNote,
          now?.version ?? 1,
          { sources: [...(now?.sources ?? []), { source: "extra00000000000000000" }] },
          SENT + 9 * 60 * MINUTE,
          "sylo",
        );
      };
      await rig.recitation.wake("apply");
      expect(JSON.parse(rig.logs[0] as string)).toMatchObject({ notes: 5, toMessage: 1, toSeed: 1, toOwn: 3, removed: 1, left: 0 });
      const cited = (await rig.store.notes.list({ limit: 20 })).find((note) => note.id === rig.messageNote)?.sources?.map((ref) => ref.source);
      expect(cited).toHaveLength(2);
      expect(cited).toContain("extra00000000000000000");
      expect((await citedBy(rig, task.id)).kind).toBe("conversation");
      expect((await citedBy(rig, korean.id)).kind).toBe("conversation");
      expect(rig.kept.get("sources.recited")).toBe("store-a");
    });
  });
});
