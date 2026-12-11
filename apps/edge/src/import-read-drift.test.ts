// An import's reading when a reply drifts from the shape asked for (client protocol, rule 457). The background model, decoding at temperature 0,
// still answers now and then with a member renamed, a quote left off from the middle of the list on, or a few tokens of broken JSON; read as it
// comes, such a reply lost the whole chunk and a person's paste read "Nothing here was about you". A reply that does not stand is asked for again,
// and the best reply of the tries is the one kept.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { importChunks, MAX_REREADS } from "@sylo/loop/extract";
import type { ExternalRuns, NewExternalRun } from "@sylo/loop/runs";
import type { NoteStore } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { ImportReading } from "./import-read.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const T0 = Date.UTC(2026, 9, 23, 9, 0, 0);
const MINUTE = 60_000;
const LINES = [
  "I keep favourite thing number 1 on my shelf.",
  "I keep favourite thing number 2 on my shelf.",
  "I keep favourite thing number 3 on my shelf.",
] as const;
const BODY = LINES.join("\n");

const fact = (quote: string) => ({ text: quote, about: [], sensitive: 0, importance: 0.5, confidence: 0.9, quote });
const skipped = { not_about_you: 0, instruction: 0, question: 0, chatter: 0 };
const SOUND = JSON.stringify({ facts: LINES.map(fact), skipped });
// Every fact names "sensitivity" for "sensitive" and "type" for "kind": all of the wrong shape.
const RENAMED = JSON.stringify({ facts: LINES.map((quote) => ({ ...fact(quote), sensitivity: 0, sensitive: undefined })), skipped });
// Two of three of the right shape, one of the wrong.
const MIXED = JSON.stringify({ facts: [fact(LINES[0]), { text: "no quote" }, fact(LINES[2])], skipped });
const BROKEN = '{"facts":[{"quote":"a","quote":null}],"error":"x"}\n</calls>';
const EMPTY = JSON.stringify({ facts: [], skipped });

/** What the model answers on a call: a reply's text, nothing at all (an outage), or a reply that ran out of room. */
type Reply = string | "outage" | "cut";
interface Rig {
  readonly calls: () => number;
  readonly ended: string[];
  /** The runs the reading opened. */
  readonly opened: NewExternalRun[];
  readonly notes: NoteStore;
  readonly logged: Record<string, unknown>[];
  readonly alarm: () => Promise<void>;
}

async function withReplies(
  replies: readonly Reply[],
  options: { readonly chunks?: number; readonly costUsd?: number; readonly body?: string },
  check: (rig: Rig) => Promise<void>,
): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`drift-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    let calls = 0;
    const ended: string[] = [];
    const opened: NewExternalRun[] = [];
    const ask: LabelModel = async (): Promise<LabelAnswer> => {
      const reply = replies[Math.min(calls, replies.length - 1)] ?? "";
      calls += 1;
      const costUsd = options.costUsd ?? 0.001;
      if (reply === "outage") {
        return { costUsd };
      }
      return reply === "cut" ? { costUsd, answered: true } : { text: reply, costUsd };
    };
    const runs: ExternalRuns = {
      open: async (request) => {
        opened.push(request);
        return true;
      },
      step: async () => undefined,
      hold: async () => undefined,
      end: async (_runId, outcome) => void ended.push(outcome),
      stop: async () => undefined,
      has: () => ended.length === 0,
    };
    const failures: unknown[] = [];
    const logged: Record<string, unknown>[] = [];
    const reading = new ImportReading({
      log: (event, fields) => void logged.push({ event, ...fields }),
      storage: state.storage,
      sources: store.sources,
      notes: store.notes,
      announcing: () => ({ step: (task: (notes: Pick<NoteStore, "add" | "edit">) => Promise<unknown>) => task(store.notes) }) as unknown as AnnouncingNotes,
      keeping: async () => ({ state: "default" }),
      now: () => T0,
      ready: () => true,
      serialize: (task) => task(),
      failed: (error) => failures.push(error),
      runs: () => runs,
      model: () => ask,
      wakeAt: () => undefined,
      changed: () => undefined,
    });
    const source = (await store.sources.sourceFor({ kind: "import", batch: "drift-import", from: "file" }, T0)).source;
    const body = options.body ?? BODY;
    store.sources.bodies.keep(source, body, T0);
    const chunked = importChunks(body);
    if (chunked.outcome !== "chunks") {
      throw new Error("the body didn't cut");
    }
    reading.begin({ source, runId: "import-drift", from: "file", chunks: options.chunks ?? chunked.chunks.length, at: T0 });
    await check({ calls: () => calls, ended, opened, notes: store.notes, logged, alarm: () => reading.alarm(T0 + 15 * MINUTE) });
    expect(failures).toEqual([]);
  });
}

const kept = async (notes: NoteStore) => (await notes.list({ limit: 100 })).filter((note) => note.by === "import");

describe("an import's reading when a reply drifts from the shape asked for", () => {
  it("asks again when every fact is of the wrong shape, and keeps the facts of the sound reply", async () => {
    await withReplies([RENAMED, SOUND], {}, async ({ calls, ended, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(2);
      expect(ended).toEqual(["done"]);
      expect(await kept(notes)).toHaveLength(3);
    });
  });

  it("opens its run as an import's own, which says where the task came from (client protocol, rule 1029)", async () => {
    await withReplies([SOUND], {}, async ({ opened, alarm }) => {
      await alarm();
      expect(opened).toMatchObject([{ runId: "import-drift", kind: "import", source: { app: "import", by: "person" } }]);
    });
  });

  it("asks again when the reply is broken JSON, and again, up to the most it may", async () => {
    await withReplies([BROKEN, BROKEN, SOUND], {}, async ({ calls, ended, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(3);
      expect(ended).toEqual(["done"]);
      expect(await kept(notes)).toHaveLength(3);
    });
  });

  it("stops asking after the most rereads and reads the chunk as the best reply it had", async () => {
    await withReplies([BROKEN, MIXED, RENAMED], {}, async ({ calls, ended, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(1 + MAX_REREADS);
      expect(ended).toEqual(["done"]);
      // the mixed reply, not the last one: its two facts of the right shape are kept
      expect(await kept(notes)).toHaveLength(2);
    });
  });

  it("does not ask again for a reply that names no fact at all: a paste with nothing about the person costs one call", async () => {
    await withReplies([EMPTY], {}, async ({ calls, ended, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(1);
      expect(ended).toEqual(["done"]);
      expect(await kept(notes)).toHaveLength(0);
    });
  });

  it("does not ask again for a sound reply", async () => {
    await withReplies([SOUND, RENAMED], {}, async ({ calls, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(1);
      expect(await kept(notes)).toHaveLength(3);
    });
  });

  it("keeps a call in hand for every chunk not read yet: an import that may make no more calls than it has chunks asks nothing again", async () => {
    await withReplies([RENAMED, SOUND], { chunks: 200 }, async ({ calls, alarm }) => {
      await alarm();
      expect(calls()).toBe(1);
    });
  });
  it("pins the boundary: one call more than the chunks left are owed allows a reread, none fewer", async () => {
    // 199 chunks announced, the first being read: 198 owed after it, the call itself and the reread make 200, the most an import may make
    await withReplies([RENAMED, SOUND], { chunks: 199 }, async ({ calls, alarm }) => {
      await alarm();
      expect(calls()).toBe(2);
    });
  });

  it("keeps the money of the chunks to come: a reread is not asked for when the import's dollars would not cover the calls owed", async () => {
    // 0.4 a call against 1 an import: the second call fits (0.8 spent, 0.4 more would pass 1 for the one after), a third would not
    await withReplies([BROKEN, BROKEN, SOUND], { costUsd: 0.4 }, async ({ calls, ended, alarm }) => {
      await alarm();
      expect(calls()).toBe(2);
      expect(ended).toEqual(["done"]);
    });
  });

  it("keeps the reply a piece already has when the second look gets no answer, and when it runs out of room", async () => {
    await withReplies([MIXED, "outage"], {}, async ({ calls, ended, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(2);
      expect(ended).toEqual(["done"]);
      expect(await kept(notes)).toHaveLength(2);
    });
    await withReplies([MIXED, "cut"], {}, async ({ calls, ended, notes, alarm }) => {
      await alarm();
      expect(calls()).toBe(2);
      expect(ended).toEqual(["done"]);
      expect(await kept(notes)).toHaveLength(2);
    });
  });

  it("reads a piece as its halves when a broken reply is followed by one that ran out of room", async () => {
    // a long body: the cut-short second look is read as two halves, each of which gets a sound reply
    const long = [
      "amber",
      "bronze",
      "cobalt",
      "dune",
      "ember",
      "fjord",
      "garnet",
      "harbor",
      "indigo",
      "jade",
      "kelp",
      "lilac",
      "mango",
      "nectar",
      "onyx",
      "pearl",
      "quartz",
      "russet",
      "saffron",
      "teal",
      "umber",
      "violet",
      "willow",
      "xenon",
      "yarrow",
      "zinc",
      "aspen",
      "birch",
      "cedar",
      "dahlia",
    ]
      .map((word) => `I keep a ${word} bowl on my shelf at home.`)
      .join("\n");
    const soundFor = (lines: readonly string[]) => JSON.stringify({ facts: lines.map(fact), skipped });
    await withReplies(
      [BROKEN, "cut", soundFor(long.split("\n").slice(0, 15)), soundFor(long.split("\n").slice(15))],
      { body: long },
      async ({ calls, ended, notes, alarm }) => {
        await alarm();
        expect(calls()).toBe(4);
        expect(ended).toEqual(["done"]);
        expect(await kept(notes)).toHaveLength(30);
      },
    );
  });

  it("counts the rereads it made, and nothing of the words, in its log", async () => {
    await withReplies([RENAMED, BROKEN, SOUND], {}, async ({ calls, logged, alarm }) => {
      await alarm();
      expect(calls()).toBe(3);
      const read = logged.find((each) => each.event === "import.read");
      expect(read).toMatchObject({ rereads: 2, calls: 3, facts: 3 });
      expect(logged.find((each) => each.event === "import.ended")).toMatchObject({ rereads: 2, calls: 3, facts: 3 });
      expect(JSON.stringify(logged)).not.toContain("favourite");
    });
  });
});
