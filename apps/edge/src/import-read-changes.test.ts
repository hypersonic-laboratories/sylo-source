// An import that says a kept fact has changed changes it instead of piling a second one beside it (client protocol, rule 457): the call is told the
// kept facts nearest the chunk by meaning, its `changes` are held to a sweep's checks, an `update` corrects the fact and a `supersede` keeps the new one and
// archives the old behind it, as history.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { EXTRACT_CHANGES_INSTRUCTION, importChunks } from "@sylo/loop/extract";
import type { ExternalRuns } from "@sylo/loop/runs";
import type { Note, NoteStore } from "@sylo/loop/store";
import type { Detail } from "@sylo/protocol/client/details";
import { describe, expect, it } from "vitest";
import { ImportReading } from "./import-read.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import type { AnnouncingNotes } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const T0 = Date.UTC(2026, 9, 16, 9, 0, 0);
const MINUTE = 60_000;
const BODY = "I left Acme last spring and now work at Lumen.\nI take my coffee black.";
const SKIPPED = { not_about_you: 0, instruction: 0, question: 0, chatter: 0 };
const fact = (text: string, quote: string, over: Record<string, unknown> = {}) => ({
  text,
  about: [],
  sensitive: false,
  importance: 0.6,
  confidence: 0.9,
  quote,
  ...over,
});

interface Rig {
  readonly notes: NoteStore;
  /** What the call was sent, one entry for each call. */
  readonly sent: { readonly system: string; readonly user: string }[];
  readonly ended: { kept: number; source: string }[];
  /** The details the paste stated, as `sylo details add` would keep them. */
  readonly details: { op: string; detail: { type: string; value: string } }[];
  /** The details Personal Info holds now, as the import reads them. */
  held: Detail[];
  /** What the reading logged, one entry for each event. */
  readonly logs: ({ event: string } & Record<string, unknown>)[];
  /** The ids the index finds near any text. */
  near: number[];
  /** The details store refuses what it is asked to keep: `no_keys` (it can't now), or `taken_out` (the person took it out of Personal Info). */
  refuse: boolean;
  refusedCode: "no_keys" | "taken_out";
  /** A fact the import `batch` wrote (its first citation), as another import's reading would have kept it. */
  fromImport(text: string, batch: string, over?: Record<string, unknown>): Promise<Note>;
  /** Forgets what the import `batch` brought: its facts go and the ones it changed come back. */
  forget(batch: string, at?: number): Promise<unknown>;
  /** Runs the reading to its end with the model answering `reply`. */
  read(reply: object): Promise<void>;
}

async function withReading(use: (rig: Rig) => Promise<void>, body = BODY): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`changes-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const clock = { now: T0 };
    const sent: Rig["sent"] = [];
    const ended: Rig["ended"] = [];
    const finished: string[] = [];
    const details: Rig["details"] = [];
    const logs: Rig["logs"] = [];
    let reply: object = { facts: [], skipped: SKIPPED };
    const ask: LabelModel = async (request): Promise<LabelAnswer> => {
      sent.push({ system: request.system, user: request.user });
      return { text: JSON.stringify(reply), costUsd: 0.001 };
    };
    const runs: ExternalRuns = {
      open: async () => true,
      step: async () => undefined,
      hold: async () => undefined,
      end: async (_runId, outcome) => void finished.push(outcome),
      stop: async () => undefined,
      has: () => finished.length === 0,
    };
    const failures: unknown[] = [];
    const rig: Rig = {
      notes: store.notes,
      sent,
      ended,
      details,
      logs,
      held: [],
      near: [],
      refuse: false,
      refusedCode: "no_keys",
      fromImport: (text, batch, over = {}) =>
        store.notes.add(text, T0 - 1000, {
          outside: true,
          by: "import",
          from: "chatgpt",
          sourceOrigin: { kind: "import", batch, from: "chatgpt" },
          quote: text,
          importance: 0.6,
          confidence: 0.9,
          ...over,
        }),
      forget: async (batch, at = T0 + 60 * MINUTE) =>
        store.sources.forgetFacts((await store.sources.sourceFor({ kind: "import", batch, from: "chatgpt" }, at)).source, at),
      read: async (answer) => {
        reply = answer;
        const reading = new ImportReading({
          log: (event, fields) => void logs.push({ event, ...fields }),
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
          relatedFactIds: async () => rig.near,
          ownDetails: async () => rig.held,
          keepDetail: async (change) => {
            if (rig.refuse) {
              return { ok: false, code: rig.refusedCode };
            }
            details.push(change as Rig["details"][number]);
            return { ok: true };
          },
          dayOf: async () => "2026-10-16",
          ended: (end) => void ended.push({ kept: end.kept, source: end.source }),
        });
        const source = (await store.sources.sourceFor({ kind: "import", batch: "changes-import", from: "file" }, T0)).source;
        store.sources.bodies.keep(source, body, T0);
        const chunked = importChunks(body);
        if (chunked.outcome !== "chunks") {
          throw new Error("the body didn't cut");
        }
        reading.begin({ source, runId: "import-changes", from: "file", chunks: chunked.chunks.length, at: T0 });
        await reading.alarm(clock.now + 15 * MINUTE);
      },
    };
    await use(rig);
    expect(failures).toEqual([]);
  });
}

const keep = (rig: Rig, text: string, over: Record<string, unknown> = {}): Promise<Note> =>
  rig.notes.add(text, T0 - 1000, { outside: false, by: "sylo", importance: 0.6, confidence: 0.9, ...over });

describe("an import's changes of kept facts", () => {
  it("tells the call the facts nearest the chunk, with an instruction for them, and not a sensitive one", async () => {
    await withReading(async (rig) => {
      const acme = await keep(rig, "You work at Acme Robotics.");
      const secret = await keep(rig, "You take insulin.", { sensitive: true });
      rig.near = [acme.id, secret.id];
      await rig.read({ facts: [], skipped: SKIPPED });
      expect(rig.sent).toHaveLength(1);
      expect(rig.sent[0]?.user).toContain(`"id":${acme.id},"text":"You work at Acme Robotics."`);
      expect(rig.sent[0]?.user).not.toContain("insulin");
      expect(rig.sent[0]?.system).toContain(EXTRACT_CHANGES_INSTRUCTION);
    });
  });

  it("sends the request every import has had when the index finds nothing near", async () => {
    await withReading(async (rig) => {
      await keep(rig, "You work at Acme Robotics.");
      await rig.read({ facts: [], skipped: SKIPPED });
      expect(rig.sent[0]?.user).not.toContain("<facts>");
      expect(rig.sent[0]?.system).not.toContain(EXTRACT_CHANGES_INSTRUCTION);
    });
  });

  it("leaves one current fact and the old one archived behind it when the paste says a fact has been replaced, and counts no new fact", async () => {
    await withReading(async (rig) => {
      const acme = await keep(rig, "You work at Acme Robotics.");
      rig.near = [acme.id];
      await rig.read({
        facts: [fact("You take your coffee black.", "I take my coffee black")],
        changes: [{ op: "supersede", id: acme.id, ...fact("You work at Lumen.", "now work at Lumen") }],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      const current = all.filter((note) => note.faded !== true).map((note) => note.text);
      expect(current.sort()).toEqual(["You take your coffee black.", "You work at Lumen."]);
      const old = all.find((note) => note.id === acme.id);
      const lumen = all.find((note) => note.text === "You work at Lumen.");
      // The old fact was kept by another writer (no citation of this paste): archived `changed`, exactly as it was, with no day it ended.
      expect(old).toMatchObject({ faded: true, replacedBy: lumen?.id, merged: "changed", text: "You work at Acme Robotics." });
      expect(old).not.toHaveProperty("until");
      expect(lumen).toMatchObject({ by: "import" });
      // The one new fact is the coffee; the replacement is a change, not a fact added.
      expect(rig.ended).toEqual([{ kept: 1, source: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) }]);
    });
  });

  it("ends the old fact on the day of the message when the paste wrote it itself", async () => {
    await withReading(async (rig) => {
      const acme = await rig.fromImport("You work at Acme Robotics.", "changes-import");
      rig.near = [acme.id];
      await rig.read({ facts: [], changes: [{ op: "supersede", id: acme.id, ...fact("You work at Lumen.", "now work at Lumen") }], skipped: SKIPPED });
      const all = await rig.notes.list({ limit: 20 });
      expect(all.find((note) => note.id === acme.id)).toMatchObject({ faded: true, merged: "newer", until: "2026-10-16" });
    });
  });

  it("corrects the words of a kept fact for an update, with the paste among its sources", async () => {
    await withReading(async (rig) => {
      // The paste wrote this fact itself (its first citation is the paste), so it may correct its words.
      const coffee = await rig.fromImport("You take your coffee with milk.", "changes-import");
      rig.near = [coffee.id];
      await rig.read({
        facts: [],
        changes: [{ op: "update", id: coffee.id, ...fact("You take your coffee black.", "I take my coffee black") }],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ id: coffee.id, text: "You take your coffee black.", by: "import" });
      expect(all[0]?.faded).not.toBe(true);
      expect(all[0]?.sources).toHaveLength(1);
    });
  });

  it("G6: an update of another import's fact keeps the paste's own fact and archives that one `changed`; forgetting the paste brings it back as it was", async () => {
    await withReading(async (rig) => {
      const taught = await rig.fromImport("You teach chemistry at Hollis Park.", "earlier-import", { day: "2024-03-01" });
      rig.near = [taught.id];
      await rig.read({
        facts: [],
        changes: [
          {
            op: "update",
            id: taught.id,
            ...fact("You taught chemistry at Hollis Park until October 2024.", "I stopped teaching in October", { until: "2024-10-01" }),
          },
        ],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      const mine = all.find((note) => note.text === "You taught chemistry at Hollis Park until October 2024.");
      const theirs = all.find((note) => note.id === taught.id);
      expect(mine).toMatchObject({ by: "import" });
      expect(mine?.sources).toHaveLength(1);
      // Nothing of the paste's words is written onto the other import's fact.
      expect(theirs).toMatchObject({ faded: true, replacedBy: mine?.id, merged: "changed", text: "You teach chemistry at Hollis Park.", day: "2024-03-01" });
      expect(theirs).not.toHaveProperty("until");
      expect(theirs?.sources?.some((ref) => ref.quote === "I stopped teaching in October")).not.toBe(true);
      await rig.forget("changes-import");
      const after = await rig.notes.list({ limit: 20 });
      expect(after.map((note) => note.id)).toEqual([taught.id]);
      expect(after[0]).toMatchObject({ text: "You teach chemistry at Hollis Park.", day: "2024-03-01" });
      expect(after[0]).not.toHaveProperty("faded");
      expect(after[0]).not.toHaveProperty("until");
      expect(JSON.stringify(after)).not.toContain("October");
    }, "I stopped teaching in October.\nI take my coffee black.");
  });

  it("makes no change to a fact the call was not told of, or one the person wrote, or one that moved on since", async () => {
    await withReading(async (rig) => {
      const told = await keep(rig, "You work at Acme Robotics.");
      const own = await keep(rig, "You work at Acme Corp.", { by: "you" });
      const unlisted = await keep(rig, "You used to work at Acme Labs.");
      rig.near = [told.id, own.id];
      await rig.read({
        facts: [],
        changes: [
          { op: "supersede", id: own.id, ...fact("You work at Lumen.", "now work at Lumen") },
          { op: "supersede", id: unlisted.id, ...fact("You work at Lumen.", "now work at Lumen") },
          { op: "update", id: 9999, ...fact("You work at Lumen.", "now work at Lumen") },
        ],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      expect(all.map((note) => note.text).sort()).toEqual(["You used to work at Acme Labs.", "You work at Acme Corp.", "You work at Acme Robotics."]);
      expect(all.every((note) => note.faded !== true)).toBe(true);
    });
  });

  it("makes no change whose quote is not in the chunk", async () => {
    await withReading(async (rig) => {
      const acme = await keep(rig, "You work at Acme Robotics.");
      rig.near = [acme.id];
      await rig.read({ facts: [], changes: [{ op: "supersede", id: acme.id, ...fact("You work at Lumen.", "I joined Lumen in March") }], skipped: SKIPPED });
      const all = await rig.notes.list({ limit: 20 });
      expect(all.map((note) => [note.text, note.faded === true])).toEqual([["You work at Acme Robotics.", false]]);
    });
  });

  it("leaves alone a fact the sweep took from the person's own chat and a fact whose weight the person pinned", async () => {
    await withReading(async (rig) => {
      const said = await keep(rig, "You work at Acme Robotics.", { said: true });
      const pinned = await keep(rig, "You work at Acme Labs.");
      await rig.notes.edit(pinned.id, pinned.version, { importance: 0.95 }, T0, "you");
      rig.near = [said.id, pinned.id];
      await rig.read({
        facts: [],
        changes: [
          { op: "supersede", id: said.id, ...fact("You work at Lumen.", "now work at Lumen") },
          { op: "update", id: pinned.id, ...fact("You work at Lumen.", "now work at Lumen") },
        ],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      expect(all.map((note) => note.text).sort()).toEqual(["You work at Acme Labs.", "You work at Acme Robotics."]);
      expect(all.every((note) => note.faded !== true)).toBe(true);
    });
  });

  it("makes at most three changes from one chunk, however many the answer names", async () => {
    await withReading(async (rig) => {
      const kept: Note[] = [];
      for (const place of ["Acme", "Beta", "Cora", "Dune", "Echo"]) {
        kept.push(await keep(rig, `You work at ${place} Robotics.`));
      }
      rig.near = kept.map((note) => note.id);
      await rig.read({
        facts: [],
        changes: kept.map((note) => ({ op: "supersede", id: note.id, ...fact("You work at Lumen.", "now work at Lumen") })),
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      expect(all.filter((note) => note.faded === true)).toHaveLength(3);
    });
  });

  it("does not say a change again as a second fact, nor count it as seen twice", async () => {
    await withReading(async (rig) => {
      const acme = await keep(rig, "You work at Acme Robotics.");
      rig.near = [acme.id];
      await rig.read({
        facts: [fact("You work at Lumen.", "now work at Lumen")],
        changes: [{ op: "supersede", id: acme.id, ...fact("You work at Lumen.", "now work at Lumen") }],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      const lumen = all.filter((note) => note.text === "You work at Lumen.");
      expect(lumen).toHaveLength(1);
      expect(lumen[0]?.seen ?? 1).toBe(1);
      expect(rig.ended).toEqual([{ kept: 0, source: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) }]);
    });
  });

  it("keeps the person's own birthday a paste states as a detail and no note (rule 832), and another person's as a note", async () => {
    await withReading(async (rig) => {
      await rig.read({
        facts: [
          fact("Your birthday is May 3, 1990.", "I was born on 3 May 1990", { key: "birthday", value: "1990-05-03" }),
          fact("Maya's birthday is June 1.", "Maya's birthday is June 1", { about: [{ name: "Maya", kind: "person" }], key: "birthday", value: "--06-01" }),
        ],
        skipped: SKIPPED,
      });
      expect(rig.details).toEqual([{ op: "put", detail: { type: "birthday", value: "1990-05-03" } }]);
      expect((await rig.notes.list({ limit: 20 })).map((note) => note.text)).toEqual(["Maya's birthday is June 1."]);
      expect(rig.ended).toEqual([{ kept: 1, source: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) }]);
    }, "I was born on 3 May 1990.\nMaya's birthday is June 1.");
  });

  it("keeps no second copy of the birthday Personal Info holds, typed or not, and lets a fact that is not a restatement through", async () => {
    await withReading(async (rig) => {
      rig.held = [{ id: "d-aaaaaaaaaa", type: "birthday", value: "1990-04-09", primary: true, at: T0 } as unknown as Detail];
      await rig.read({
        facts: [fact("Your birthday is April 9, 1990.", "I was born on April 9, 1990"), fact("You turned 36 in April.", "I was born on April 9, 1990")],
        skipped: SKIPPED,
      });
      expect(rig.details).toEqual([]);
      expect((await rig.notes.list({ limit: 20 })).map((note) => note.text)).toEqual(["You turned 36 in April."]);
    }, "I was born on April 9, 1990.");
  });

  it("drops a pasted birthday the person took out of Personal Info, as a detail and as a note: their decision (rule 832)", async () => {
    await withReading(async (rig) => {
      rig.refuse = true;
      rig.refusedCode = "taken_out";
      await rig.read({
        facts: [fact("Your birthday is May 3, 1990.", "I was born on 3 May 1990", { key: "birthday", value: "1990-05-03" })],
        skipped: SKIPPED,
      });
      expect(rig.details).toEqual([]);
      expect((await rig.notes.list({ limit: 20 })).map((note) => note.text)).toEqual([]);
      // their decision, so it is counted as held and never as a fact dropped
      expect(rig.logs.find((line) => line.event === "import.read")).toMatchObject({ details_held: 1, dropped: 0 });
      expect(rig.logs.find((line) => line.event === "import.ended")).toMatchObject({ details_held: 1, dropped: 0 });
    }, "I was born on 3 May 1990.");
  });

  it("keeps no note from a change that states the person's own birthday: an update or a supersede meets the same gate as a new fact (rule 832)", async () => {
    await withReading(async (rig) => {
      const old = await keep(rig, "You were born in 1990.");
      const other = await keep(rig, "You were born in spring.");
      rig.near = [old.id, other.id];
      await rig.read({
        facts: [],
        changes: [
          { op: "update", id: old.id, ...fact("Your birthday is May 3, 1990.", "I was born on 3 May 1990", { key: "birthday", value: "1990-05-03" }) },
          { op: "supersede", id: other.id, ...fact("Your birthday is May 3, 1990.", "I was born on 3 May 1990", { key: "birthday", value: "1990-05-03" }) },
        ],
        skipped: SKIPPED,
      });
      const all = await rig.notes.list({ limit: 20 });
      expect(all.map((note) => note.text).sort()).toEqual(["You were born in 1990.", "You were born in spring."]);
      expect(all.some((note) => note.faded === true)).toBe(false);
      expect(rig.details.length).toBeGreaterThan(0);
      expect(rig.details.every((change) => change.detail.value === "1990-05-03")).toBe(true);
    }, "I was born on 3 May 1990.");
  });

  it("adds up the facts held across the chunks of a long paste, as held and not as dropped", async () => {
    const body = Array.from({ length: 120 }, () => "I was born on 3 May 1990 and I like long walks in the park near home.").join("\n");
    const chunks = importChunks(body);
    expect(chunks.outcome === "chunks" && chunks.chunks.length).toBeGreaterThan(1);
    await withReading(async (rig) => {
      rig.refuse = true;
      rig.refusedCode = "taken_out";
      await rig.read({
        facts: [fact("Your birthday is May 3, 1990.", "I was born on 3 May 1990", { key: "birthday", value: "1990-05-03" })],
        skipped: SKIPPED,
      });
      const ended = rig.logs.find((line) => line.event === "import.ended");
      expect(ended).toMatchObject({ dropped: 0, details_held: chunks.outcome === "chunks" ? chunks.chunks.length : 0 });
    }, body);
  });

  it("keeps a pasted birthday as a note when it is someone else's by its words or the details store won't take it, and a pasted name always as a note", async () => {
    await withReading(async (rig) => {
      rig.refuse = true;
      await rig.read({
        facts: [
          fact("Your birthday is May 3, 1990.", "I was born on 3 May 1990", { key: "birthday", value: "1990-05-03" }),
          fact("Your wife's birthday is July 4.", "my wife's birthday is July 4", { key: "birthday", value: "--07-04" }),
          fact("Your name is Jack Kim.", "my name is Jack Kim", { key: "name", value: "Jack Kim" }),
        ],
        skipped: SKIPPED,
      });
      expect(rig.details).toEqual([]);
      expect((await rig.notes.list({ limit: 20 })).map((note) => note.text).sort()).toEqual([
        "Your birthday is May 3, 1990.",
        "Your name is Jack Kim.",
        "Your wife's birthday is July 4.",
      ]);
      expect(rig.ended).toEqual([{ kept: 3, source: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) }]);
    }, "I was born on 3 May 1990.\nmy wife's birthday is July 4\nmy name is Jack Kim");
  });
});
