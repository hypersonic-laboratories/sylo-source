// The one-time rating of the notes already kept, in workerd, over a plaintext store with a fake model: which notes it sends, what it changes, that a
// second pass adds nothing, that a note giving a way to reach somebody is masked and never sent, and that a failing model or a busy object holds it back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Note, NoteStore } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelModel } from "./note-labels.ts";
import { NoteWeightDesk, WEIGHT_CALLS_A_DAY } from "./note-weight-desk.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";

const AT = Date.UTC(2026, 9, 23, 9);

function askedOf(user: string): { n: number; text: string }[] {
  return JSON.parse(user.match(/<notes>\n(.*?)\n<\/notes>/su)?.[1] ?? "[]") as { n: number; text: string }[];
}

type Edit = { readonly id: number; readonly change: Parameters<NoteStore["edit"]>[2] };

interface Rig {
  readonly desk: NoteWeightDesk;
  readonly notes: Note[];
  readonly asked: { n: number; text: string }[][];
  readonly edits: Edit[];
  readonly flags: { busy: boolean; fail: boolean; changed: number; locked: boolean; seeded: Set<number>; refuse: boolean };
  readonly kv: DurableObjectStorage["kv"];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly undo: () => readonly unknown[];
  readonly settled: () => Promise<void>;
}

/** A note as the store keeps one before the shapes of how somebody is reached marked it. */
function kept(id: number, text: string, extra: Partial<Note> = {}): Note {
  return { id, at: AT, by: "sylo", text, version: 1, ...extra };
}

async function withRig<T>(name: string, notes: Note[], answer: (asked: { n: number; text: string }[]) => unknown, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const asked: Rig["asked"] = [];
    const edits: Edit[] = [];
    const logs: Rig["logs"] = [];
    const work: Promise<unknown>[] = [];
    const flags: Rig["flags"] = { busy: false, fail: false, changed: 0, locked: false, seeded: new Set(), refuse: false };
    const model: LabelModel = async ({ user }) => {
      const read = askedOf(user);
      asked.push(read);
      return flags.fail ? { costUsd: 0.0001 } : { text: JSON.stringify(answer(read)), costUsd: 0.0001 };
    };
    const store = {
      edit: async (id: number, _version: number, change: Edit["change"]) => {
        if (flags.locked) {
          throw new SealedStoreLocked();
        }
        if (flags.refuse) {
          return { outcome: "changed" as const };
        }
        edits.push({ id, change });
        return { outcome: "done" as const };
      },
    } as unknown as Pick<NoteStore, "edit">;
    const desk = new NoteWeightDesk({
      log: (event, fields) => {
        logs.push({ event, fields });
      },
      storage: state.storage,
      notes: { list: async () => notes },
      step: (task) => task(store),
      model: () => model,
      ready: () => true,
      connected: () => true,
      busy: () => flags.busy,
      seeded: () => flags.seeded,
      changed: () => {
        flags.changed += 1;
      },
      keepAlive: (each) => work.push(each),
      failed: (error) => {
        throw error;
      },
      now: () => AT,
    });
    return run({
      desk,
      notes,
      asked,
      edits,
      flags,
      logs,
      kv: state.storage.kv,
      settled: async () => void (await Promise.all(work)),
      undo: () => state.storage.kv.get<unknown[]>("notes.weight.log") ?? [],
    });
  });
}

const NOTES = [
  kept(1, "Lives in Porto", { importance: 0.9 }),
  kept(2, "Asked how to stop a phone screen waking when it is lifted", { importance: 0.5 }),
  kept(3, "Likes oat milk", { importance: 0.3 }),
  kept(4, "Their number is 415 555 0132", { importance: 0.5 }),
  kept(5, "Typed by the person", { by: "you", importance: 0.5 }),
  kept(6, "Hidden thing", { sensitive: true, importance: 0.5 }),
  kept(7, "Rated by the person", { importanceBy: "you", importance: 0.5 }),
  kept(8, "A flight to Lisbon next week", { importance: 0.6 }),
];

describe("the rating of the notes already kept", () => {
  it("sends only the notes it may read, lowers what is said in passing, lifts what lasts, and marks a way to reach somebody", async () => {
    await withRig(
      "note-weight-1",
      NOTES,
      (asked) => ({
        little: asked.filter(({ text }) => text.startsWith("Asked")).map(({ n }) => n),
        lasting: asked.filter(({ text }) => text.startsWith("Likes")).map(({ n }) => n),
      }),
      async (rig) => {
        await rig.desk.run();
        expect(rig.asked.flat().map(({ n }) => n)).toEqual([2, 3, 8]);
        expect(rig.edits).toEqual([
          { id: 4, change: { sensitive: true } },
          { id: 2, change: { importance: 0.2, horizon: "short" } },
          { id: 3, change: { importance: 0.4 } },
        ]);
        expect(rig.desk.done).toBe(true);
        expect(rig.flags.changed).toBe(1);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "done", calls: 1, sent: 3, little: 1, lasting: 1, masked: 1 });
        // only numbers, the weight each had and whether it was short: never a word
        expect(rig.undo()).toEqual([
          [4, 0.5, false, "masked"],
          [2, 0.5, false, "little"],
          [3, 0.3, false, "lasting"],
        ]);

        // Once: a second pass asks nothing and changes nothing.
        await rig.desk.run();
        expect(rig.asked).toHaveLength(1);
        expect(rig.edits).toHaveLength(3);
      },
    );
  });

  it("holds the pass where it was when the model fails, and goes on from there", async () => {
    await withRig(
      "note-weight-2",
      [kept(1, "Asked something once", { importance: 0.5 })],
      (asked) => ({ little: asked.map(({ n }) => n), lasting: [] }),
      async (rig) => {
        rig.flags.fail = true;
        await rig.desk.run();
        expect(rig.desk.done).toBe(false);
        expect(rig.edits).toHaveLength(0);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "failed" });
        rig.flags.fail = false;
        await rig.desk.run();
        expect(rig.desk.done).toBe(true);
        expect(rig.edits).toEqual([{ id: 1, change: { importance: 0.2, horizon: "short" } }]);
      },
    );
  });

  it("never believes a note the model was not asked about", async () => {
    await withRig(
      "note-weight-3",
      NOTES,
      () => ({ little: [1, 5, 6, 7, 99], lasting: [] }),
      async (rig) => {
        await rig.desk.run();
        expect(rig.edits.filter((edit) => "importance" in edit.change)).toEqual([]);
      },
    );
  });

  it("makes no call while the object is busy, and goes on once it is not", async () => {
    await withRig(
      "note-weight-4",
      NOTES,
      () => ({ little: [], lasting: [] }),
      async (rig) => {
        rig.flags.busy = true;
        await rig.desk.run();
        expect(rig.asked).toHaveLength(0);
        expect(rig.desk.done).toBe(false);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "held", calls: 0 });
        rig.flags.busy = false;
        await rig.desk.run();
        expect(rig.asked).toHaveLength(1);
        expect(rig.desk.done).toBe(true);
      },
    );
  });

  it("stops at the day's calls, and goes on the next day", async () => {
    await withRig(
      "note-weight-5",
      NOTES,
      () => ({ little: [], lasting: [] }),
      async (rig) => {
        rig.kv.put("notes.weight.day", { day: new Date(AT).toISOString().slice(0, 10), calls: WEIGHT_CALLS_A_DAY });
        await rig.desk.run();
        expect(rig.asked).toHaveLength(0);
        expect(rig.desk.done).toBe(false);
        rig.kv.put("notes.weight.day", { day: "2026-10-22", calls: WEIGHT_CALLS_A_DAY });
        await rig.desk.run();
        expect(rig.asked).toHaveLength(1);
        expect(rig.desk.done).toBe(true);
      },
    );
  });

  it("holds where it was when the keys go mid-pass, marks nothing the person unmarked, and finishes later", async () => {
    await withRig(
      "note-weight-6",
      [kept(1, "Asked something once", { importance: 0.5 }), kept(2, "Number is 415 555 0132", { importance: 0.5, unmarked: true })],
      (asked) => ({ little: asked.map(({ n }) => n), lasting: [] }),
      async (rig) => {
        rig.flags.locked = true;
        await rig.desk.run();
        expect(rig.desk.done).toBe(false);
        expect(rig.edits).toEqual([]);
        rig.flags.locked = false;
        await rig.desk.run();
        expect(rig.desk.done).toBe(true);
        expect(rig.edits).toEqual([{ id: 1, change: { importance: 0.2, horizon: "short" } }]);
      },
    );
  });

  it("never rates a note the seed made, and puts one the first version rated back as it was, once", async () => {
    await withRig(
      "note-weight-7",
      [
        kept(1, "A pod is a private space in the cloud", { importance: 0.2, horizon: "short", version: 2 }),
        kept(2, "Asked something once", { importance: 0.5 }),
      ],
      (asked) => ({ little: asked.map(({ n }) => n), lasting: [] }),
      async (rig) => {
        rig.flags.seeded = new Set([1]);
        // the first version's undo list: it rated the seed's note a little (it was 0.5 and not short) and the other too
        rig.kv.put("notes.weight", { version: 1, upto: 2, next: 2, masked: true, done: true });
        rig.kv.put("notes.weight.log", [
          [1, 0.5, false, "little"],
          [2, 0.5, false, "little"],
        ]);
        await rig.desk.run();
        expect(rig.edits).toEqual([{ id: 1, change: { importance: 0.5, horizon: "long" } }]);
        expect(rig.asked).toHaveLength(0);
        expect(rig.desk.done).toBe(true);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ restored: 1 });
        expect(rig.undo()).toEqual([[2, 0.5, false, "little"]]);
        await rig.desk.run();
        expect(rig.edits).toHaveLength(1);
      },
    );
  });

  it("puts back no seed note the person changed, archived or weighed since, or one that is not at the weight the pass gave it", async () => {
    await withRig(
      "note-weight-9",
      [
        kept(1, "Mine now", { importance: 0.2, horizon: "short", by: "you" }),
        kept(2, "Weighed by the person", { importance: 0.2, horizon: "short", importanceBy: "you" }),
        kept(3, "Archived", { importance: 0.2, horizon: "short", faded: true }),
        kept(4, "Moved on since", { importance: 0.7, horizon: "short" }),
      ],
      () => ({ little: [], lasting: [] }),
      async (rig) => {
        rig.flags.seeded = new Set([1, 2, 3, 4, 99]);
        rig.kv.put("notes.weight", { version: 1, upto: 4, next: 4, masked: true, done: true });
        rig.kv.put(
          "notes.weight.log",
          [1, 2, 3, 4, 99].map((id) => [id, 0.5, false, "little"]),
        );
        await rig.desk.run();
        expect(rig.edits).toEqual([]);
        expect(rig.desk.done).toBe(true);
      },
    );
  });

  it("tries the repair again when an edit does not go through, and gives up after three stretches", async () => {
    await withRig(
      "note-weight-10",
      [kept(1, "A pod is a private space", { importance: 0.2, horizon: "short" })],
      () => ({ little: [], lasting: [] }),
      async (rig) => {
        rig.flags.seeded = new Set([1]);
        rig.kv.put("notes.weight", { version: 1, upto: 1, next: 1, masked: true, done: true });
        rig.kv.put("notes.weight.log", [[1, 0.5, false, "little"]]);
        rig.flags.refuse = true;
        await rig.desk.run();
        await rig.desk.run();
        expect(rig.kv.get("notes.weight.fixed")).toBeUndefined();
        expect(rig.undo()).toHaveLength(1);
        rig.flags.refuse = false;
        await rig.desk.run();
        expect(rig.edits).toEqual([{ id: 1, change: { importance: 0.5, horizon: "long" } }]);
        expect(rig.kv.get("notes.weight.fixed")).toBe(1);
      },
    );
  });

  it("puts the seed's notes back even while the object is busy, and makes no rating call then", async () => {
    await withRig(
      "note-weight-11",
      [kept(1, "A pod is a private space", { importance: 0.2, horizon: "short" }), kept(2, "Asked something once", { importance: 0.5 })],
      () => ({ little: [], lasting: [] }),
      async (rig) => {
        rig.flags.seeded = new Set([1]);
        rig.kv.put("notes.weight", { version: 1, upto: 2, next: 2, masked: true, done: true });
        rig.kv.put("notes.weight.log", [[1, 0.5, false, "little"]]);
        rig.flags.busy = true;
        rig.desk.wake();
        await rig.settled();
        expect(rig.edits).toEqual([{ id: 1, change: { importance: 0.5, horizon: "long" } }]);
        expect(rig.asked).toHaveLength(0);
        expect(rig.kv.get("notes.weight.fixed")).toBe(1);
      },
    );
  });

  it("does not send a seed's note to the model", async () => {
    await withRig(
      "note-weight-8",
      [kept(1, "A pod is a private space", { importance: 0.5 }), kept(2, "Asked something once", { importance: 0.5 })],
      (asked) => ({ little: asked.map(({ n }) => n), lasting: [] }),
      async (rig) => {
        rig.flags.seeded = new Set([1]);
        await rig.desk.run();
        expect(rig.asked.flat().map(({ n }) => n)).toEqual([2]);
      },
    );
  });
});
