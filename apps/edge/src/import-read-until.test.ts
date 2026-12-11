// A pasted trip keeps the day it ends (client protocol, rule 1015): the import writes the model's `until` as the fact's own end, and drops one
// beyond a year from the import's day.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { importChunks } from "@sylo/loop/extract";
import type { ExternalRuns } from "@sylo/loop/runs";
import type { NoteStore } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { ImportReading } from "./import-read.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const T0 = Date.UTC(2026, 9, 16, 9, 0, 0);
const MINUTE = 60_000;
const BODY = "I am flying to Lisbon on the 12th, back on the 19th.\nI am flying to Mars someday.";
interface Rig {
  readonly reading: ImportReading;
  readonly clock: { now: number };
  readonly day: { open: boolean };
  /**
   * `closesDay`: the next call is the one that uses the account's day up, refused unanswered. `cutsShort`: the next call runs out of room to
   * answer, and the account's day is used up with it.
   */
  readonly model: { down: boolean; calls: number; closesDay: boolean; cutsShort: boolean };
  readonly ended: string[];
  readonly notes: NoteStore;
  /** One alarm at the clock's time. */
  alarm(): Promise<void>;
}

async function withReading(use: (rig: Rig) => Promise<void>, body = BODY): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`unanswered-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const clock = { now: T0 };
    const day: Rig["day"] = { open: true };
    const model: Rig["model"] = { down: true, calls: 0, closesDay: false, cutsShort: false };
    const ended: string[] = [];
    const ask: LabelModel = async (_request): Promise<LabelAnswer> => {
      model.calls += 1;
      if (model.closesDay) {
        model.closesDay = false;
        day.open = false;
      }
      if (model.cutsShort) {
        model.cutsShort = false;
        day.open = false;
        return { costUsd: 0.001, answered: true };
      }
      if (model.down || !day.open) {
        return { costUsd: 0 };
      }
      const facts = [
        {
          text: "You are flying to Lisbon on 2026-10-12 and back on 2026-10-19.",
          about: [],
          sensitive: false,
          importance: 0.5,
          confidence: 0.9,
          claim: "state",
          until: "2026-10-19",
          quote: "flying to Lisbon on the 12th, back on the 19th",
        },
        {
          text: "You are flying to Mars someday.",
          about: [],
          sensitive: false,
          importance: 0.5,
          confidence: 0.9,
          claim: "state",
          until: "2031-01-01",
          quote: "flying to Mars someday",
        },
      ];
      return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0.001 };
    };
    const runs: ExternalRuns = {
      open: async () => true,
      step: async () => undefined,
      hold: async () => undefined,
      end: async (_runId, outcome) => void ended.push(outcome),
      stop: async () => undefined,
      has: () => ended.length === 0,
    };
    const failures: unknown[] = [];
    const reading = new ImportReading({
      log: () => undefined,
      storage: state.storage,
      sources: store.sources,
      notes: store.notes,
      announcing: () => ({ step: (task: (notes: Pick<NoteStore, "add" | "edit">) => Promise<unknown>) => task(store.notes) }) as unknown as AnnouncingNotes,
      keeping: async () => ({ state: "default" }),
      now: () => clock.now,
      ready: () => true,
      serialize: (task) => task(),
      failed: (error) => failures.push(error),
      runs: () => runs,
      model: () => ask,
      accountDay: () => day.open,
      wakeAt: () => undefined,
      changed: () => undefined,
      dayOf: async () => "2026-10-16",
    });
    const source = (await store.sources.sourceFor({ kind: "import", batch: "unanswered-import", from: "file" }, T0)).source;
    store.sources.bodies.keep(source, body, T0);
    const chunked = importChunks(body);
    if (chunked.outcome !== "chunks") {
      throw new Error("the body didn't cut");
    }
    reading.begin({ source, runId: "import-unanswered", from: "file", chunks: chunked.chunks.length, at: T0 });
    await use({ reading, clock, day, model, ended, notes: store.notes, alarm: () => reading.alarm(clock.now + 15 * MINUTE) });
    expect(failures).toEqual([]);
  });
}

describe("an import's trips", () => {
  it("keeps the day a pasted trip ends, and not one a year off", async () => {
    await withReading(async ({ model, alarm, notes, ended }) => {
      model.down = false;
      await alarm();
      expect(ended).toEqual(["done"]);
      const kept = (await notes.list({ limit: 10 })).filter((note) => note.by === "import");
      expect(kept.map((note) => [note.text, note.until])).toEqual(
        expect.arrayContaining([["You are flying to Lisbon on 2026-10-12 and back on 2026-10-19.", "2026-10-19"]]),
      );
      expect(kept.find((note) => note.text.includes("Mars"))?.until).toBeUndefined();
    });
  });
});
