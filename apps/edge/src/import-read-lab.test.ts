// A pasted list is read for what the person told their Sylo to keep: in lab the call is not told to skip every code, and in the default mode it is.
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
const BODY = "My gym locker code is 4471.";

async function read(keepsCodes: boolean | undefined): Promise<{ readonly systems: string[]; readonly kept: string[] }> {
  const systems: string[] = [];
  const kept: string[] = [];
  await runInDurableObject(persons.get(persons.idFromName(`lab-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const ask: LabelModel = async (request): Promise<LabelAnswer> => {
      systems.push(request.system);
      const fact = {
        text: "Your gym locker code is 4471.",
        about: [],
        sensitive: true,
        importance: 0.5,
        confidence: 0.9,
        claim: "state",
        quote: "My gym locker code is 4471.",
      };
      return { text: JSON.stringify({ facts: [fact], skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0.001 };
    };
    const ended: string[] = [];
    const runs: ExternalRuns = {
      open: async () => true,
      step: async () => undefined,
      hold: async () => undefined,
      end: async (_runId, outcome) => void ended.push(outcome),
      stop: async () => undefined,
      has: () => ended.length === 0,
    };
    const reading = new ImportReading({
      log: () => undefined,
      storage: state.storage,
      sources: store.sources,
      notes: store.notes,
      announcing: () => ({ step: (task: (notes: Pick<NoteStore, "add" | "edit">) => Promise<unknown>) => task(store.notes) }) as unknown as AnnouncingNotes,
      keeping: async () => ({ state: "default" }),
      now: () => T0,
      ready: () => true,
      serialize: (task) => task(),
      failed: (error) => {
        throw error;
      },
      runs: () => runs,
      model: () => ask,
      accountDay: () => true,
      wakeAt: () => undefined,
      changed: () => undefined,
      dayOf: async () => "2026-10-16",
      ...(keepsCodes === undefined ? {} : { keepsCodes: () => keepsCodes }),
    });
    const source = (await store.sources.sourceFor({ kind: "import", batch: "lab-import", from: "file" }, T0)).source;
    store.sources.bodies.keep(source, BODY, T0);
    const chunked = importChunks(BODY);
    if (chunked.outcome !== "chunks") {
      throw new Error("the body didn't cut");
    }
    reading.begin({ source, runId: "import-lab", from: "file", chunks: chunked.chunks.length, at: T0 });
    await reading.alarm(T0 + 15 * MINUTE);
    kept.push(...(await store.notes.list({ limit: 10 })).filter((note) => note.by === "import").map((note) => note.text));
  });
  return { systems, kept };
}

describe("an import read in lab", () => {
  it("is not told to skip a locker code, and keeps the fact", async () => {
    const lab = await read(true);
    expect(lab.systems.length).toBeGreaterThan(0);
    for (const system of lab.systems) {
      expect(system).not.toContain("a locker code");
    }
    expect(lab.kept).toEqual(["Your gym locker code is 4471."]);
  });

  it("is told to skip it in the default mode, as it always was", async () => {
    for (const keepsCodes of [false, undefined]) {
      const normal = await read(keepsCodes);
      expect(normal.systems.length).toBeGreaterThan(0);
      for (const system of normal.systems) {
        expect(system).toContain("a locker code");
      }
    }
  });
});
