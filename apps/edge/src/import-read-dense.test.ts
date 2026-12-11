// An import's reading of a dense list of one-line facts (client protocol, rules 455 to 459). The background model once ran out of output room on
// such a chunk three times in three, so a reply cut short was taken for an outage, the same chunk was called again after one, two, four minutes and
// so on, and the import was cut as failed after about an hour with nothing kept. A reply cut short now means "read less at once": the chunk is read
// as two halves, and no try is spent.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { importChunks } from "@sylo/loop/extract";
import { denseList } from "@sylo/loop/extract-fixtures";
import type { ExternalRuns } from "@sylo/loop/runs";
import type { NoteStore } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { ImportReading } from "./import-read.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const T0 = Date.UTC(2026, 9, 22, 9, 0, 0);
const MINUTE = 60_000;
const LINES = 700;

interface Rig {
  readonly reading: ImportReading;
  readonly clock: { now: number };
  /** The calls made, the size of each piece it read, and the lines each answered. */
  readonly calls: { readonly sizes: number[]; answered: number };
  readonly ended: string[];
  readonly notes: NoteStore;
  /** The reading's chunk count. */
  readonly chunks: number;
  alarm(): Promise<void>;
}

/**
 * `roomPoints`: how much text the model can answer for. A piece longer than that makes it run out of output room (a reply cut short, no text);
 * a shorter one is answered, a fact for each line of it, quoted word for word.
 */
async function withReading(body: string, roomPoints: number, use: (rig: Rig) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`dense-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const clock = { now: T0 };
    const calls: Rig["calls"] = { sizes: [], answered: 0 };
    const ended: string[] = [];
    const ask: LabelModel = async (request): Promise<LabelAnswer> => {
      const piece = JSON.parse(request.user.match(/<text>\n(.*?)\n<\/text>/su)?.[1] ?? '""') as string;
      calls.sizes.push(piece.length);
      if (piece.length > roomPoints) {
        return { costUsd: 0.0002, answered: true };
      }
      // A call names at most 60 facts, as the instruction asks.
      const lines = piece.split("\n").filter((line) => line.startsWith("I own "));
      const facts = lines.slice(0, 60).map((line) => ({ text: line, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote: line }));
      calls.answered += facts.length;
      return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0.0001 };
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
      wakeAt: () => undefined,
      changed: () => undefined,
    });
    const source = (await store.sources.sourceFor({ kind: "import", batch: "dense-import", from: "chatgpt" }, T0)).source;
    store.sources.bodies.keep(source, body, T0);
    const chunked = importChunks(body);
    if (chunked.outcome !== "chunks") {
      throw new Error("the body didn't cut");
    }
    reading.begin({ source, runId: "import-dense", from: "chatgpt", chunks: chunked.chunks.length, at: T0 });
    await use({ reading, clock, calls, ended, notes: store.notes, chunks: chunked.chunks.length, alarm: () => reading.alarm(clock.now + 15 * MINUTE) });
    expect(failures).toEqual([]);
  });
}

describe("an import's reading of a dense list of one-line facts", () => {
  it("keeps what both halves of a chunk name, though together they name more facts than one call may", async () => {
    // Short lines: a chunk holds about 120 of them, so its halves name 60 each at most. Room for 750 characters makes pieces of about 30.
    const body = Array.from({ length: 460 }, (_, at) => `I own cup number ${at + 1}.`).join("\n");
    await withReading(body, 750, async ({ ended, notes, alarm }) => {
      await alarm();
      expect(ended).toEqual(["done"]);
      expect((await notes.list({ limit: 1000 })).filter((note) => note.by === "import")).toHaveLength(460);
    });
  });

  it("keeps every line of a 700-line list when each call can answer for a whole chunk, in one call a chunk", async () => {
    await withReading(denseList(LINES), 3000, async ({ reading, calls, ended, notes, chunks, alarm }) => {
      await alarm();
      expect(ended).toEqual(["done"]);
      expect(reading.pending()).toBe(false);
      expect(calls.sizes).toHaveLength(chunks);
      expect(Math.max(...calls.sizes)).toBeLessThanOrEqual(3000);
      expect((await notes.list({ limit: 1000 })).filter((note) => note.by === "import")).toHaveLength(LINES);
    });
  });

  it("reads a chunk the model ran out of room on as two halves at once, with no wait and no try spent, and still keeps all 700 lines", async () => {
    // The model can answer for 1,600 characters, about half a chunk: every chunk is cut short once and read as halves.
    await withReading(denseList(LINES), 1600, async ({ reading, clock, calls, ended, notes, chunks, alarm }) => {
      await alarm();
      expect(ended).toEqual(["done"]);
      expect(reading.pending()).toBe(false);
      // One whole call and two halves for each chunk, in one alarm's slice: nothing waited for.
      expect(calls.sizes).toHaveLength(chunks * 3);
      expect(clock.now).toBe(T0);
      expect((await notes.list({ limit: 1000 })).filter((note) => note.by === "import")).toHaveLength(LINES);
    });
  });

  it("halves again where a half is still too much, and gives up only on a piece too short to halve", async () => {
    await withReading(denseList(LINES), 700, async ({ ended, calls, notes, alarm }) => {
      await alarm();
      expect(ended).toEqual(["done"]);
      expect(Math.min(...calls.sizes)).toBeGreaterThanOrEqual(1);
      expect((await notes.list({ limit: 1000 })).filter((note) => note.by === "import")).toHaveLength(LINES);
    });
    // Nothing is small enough: every piece is halved to the shortest, and the import ends done with nothing kept rather than failed after an hour.
    await withReading(denseList(60), 100, async ({ ended, calls, notes, alarm }) => {
      await alarm();
      expect(ended).toEqual(["done"]);
      expect(calls.sizes.length).toBeLessThan(200);
      expect(Math.min(...calls.sizes)).toBeGreaterThanOrEqual(200);
      expect((await notes.list({ limit: 1000 })).filter((note) => note.by === "import")).toHaveLength(0);
    });
  });
});
