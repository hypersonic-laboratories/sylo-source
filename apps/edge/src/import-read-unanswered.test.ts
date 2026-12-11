// An import's reading when a call gives no answer (client protocol, rules 456 and 459). An outage is tried again at once, then later and
// later, and the reading is cut short only after about an hour of nothing; the account's day of paid work used up is no failure at all: the
// reading waits for the next day and makes no call meanwhile. It once cut a reading short as failed after two empty answers, either way.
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
// Long enough to be read as two halves (a piece is halved only above 400 characters).
const LONG_LINES = 30;
const LONG = Array.from({ length: LONG_LINES }, (_, at) => `I keep favourite thing number ${at + 1} on my shelf.`).join("\n");
const BODY = Array.from({ length: 3 }, (_, at) => `I keep favourite thing number ${at + 1} on my shelf.`).join("\n");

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
    const ask: LabelModel = async (request): Promise<LabelAnswer> => {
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
      const chunk = JSON.parse(request.user.match(/<text>\n(.*?)\n<\/text>/su)?.[1] ?? '""') as string;
      const facts = [...chunk.matchAll(/I keep favourite thing number \d+ on my shelf\./gu)].map((match) => ({
        text: match[0],
        about: [],
        sensitive: false,
        importance: 0.5,
        confidence: 0.9,
        quote: match[0],
      }));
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

describe("an import's reading when a call gives no answer", () => {
  it("is tried again later after an outage, waiting its time, and reads the paste once the model answers", async () => {
    await withReading(async ({ reading, clock, model, ended, notes, alarm }) => {
      await alarm();
      // Two at once, then a wait.
      expect(model.calls).toBe(2);
      expect(reading.pending()).toBe(true);
      expect(ended).toEqual([]);
      // An alarm before the wait is out makes no call.
      clock.now += 30_000;
      await alarm();
      expect(model.calls).toBe(2);
      clock.now += MINUTE;
      await alarm();
      expect(model.calls).toBe(3);
      // The next wait is longer; the model is back by then.
      model.down = false;
      clock.now += MINUTE;
      await alarm();
      expect(model.calls).toBe(3);
      clock.now += 2 * MINUTE;
      await alarm();
      expect(model.calls).toBe(4);
      expect(ended).toEqual(["done"]);
      expect((await notes.list({ limit: 10 })).filter((note) => note.by === "import")).toHaveLength(3);
    });
  });

  it("is cut short only after about an hour of a provider that answers nothing", async () => {
    await withReading(async ({ reading, clock, model, ended, alarm }) => {
      for (let each = 0; each < 20 && ended.length === 0; each += 1) {
        await alarm();
        clock.now += 31 * MINUTE;
      }
      expect(model.calls).toBe(8);
      expect(ended).toEqual(["failed"]);
      expect(reading.pending()).toBe(false);
    });
  });

  it("waits for the account's next day, spending no try and making no call while the day is used up", async () => {
    await withReading(async ({ reading, clock, day, model, ended, notes, alarm }) => {
      model.down = false;
      day.open = false;
      // The day ran out before the first call: none is made.
      await alarm();
      expect(model.calls).toBe(0);
      for (let each = 0; each < 10; each += 1) {
        clock.now += 30 * MINUTE;
        await alarm();
      }
      expect(model.calls).toBe(0);
      expect(reading.pending()).toBe(true);
      expect(ended).toEqual([]);
      // The next day: read whole.
      day.open = true;
      clock.now += MINUTE;
      await alarm();
      expect(ended).toEqual(["done"]);
      expect((await notes.list({ limit: 10 })).filter((note) => note.by === "import")).toHaveLength(3);
    });
  });

  it("does not count a call the account's day refused as a failed one", async () => {
    await withReading(async ({ clock, day, model, ended, alarm }) => {
      model.down = false;
      // The day runs out with the first call: it answers nothing, and the reading waits rather than trying again.
      model.closesDay = true;
      await alarm();
      expect(model.calls).toBe(1);
      expect(ended).toEqual([]);
      clock.now += 60 * MINUTE;
      await alarm();
      expect(model.calls).toBe(1);
      day.open = true;
      clock.now += MINUTE;
      await alarm();
      expect(ended).toEqual(["done"]);
    });
  });

  it("leaves the halves of a chunk the account's day stopped for the next day, not dropped, and reads the chunk then", async () => {
    await withReading(async ({ reading, clock, day, model, ended, notes, alarm }) => {
      model.down = false;
      // The chunk runs out of room to answer, and the day is used up with that call: its halves are not read, and the reading waits.
      model.cutsShort = true;
      await alarm();
      expect(model.calls).toBe(1);
      expect(reading.pending()).toBe(true);
      expect(ended).toEqual([]);
      clock.now += 60 * MINUTE;
      await alarm();
      expect(model.calls).toBe(1);
      // The next day the chunk is read again, and all of it is kept.
      day.open = true;
      clock.now += MINUTE;
      await alarm();
      expect(ended).toEqual(["done"]);
      expect((await notes.list({ limit: 100 })).filter((note) => note.by === "import")).toHaveLength(LONG_LINES);
    }, LONG);
  });
});
