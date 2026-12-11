// The weekly tidy of the memory, in workerd, over a plaintext store with a fake model: what it sends, what it archives and what it leaves, that it never
// touches what the person wrote, that it runs once a week and goes on where it stopped, and that the account's day, a busy object, a setting and a model
// that fails hold it back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CLEANUP_BATCH, CLEANUP_MAX_CALLS } from "@sylo/loop/cleanup";
import type { KeepingRead, Note } from "@sylo/loop/store";
import { describe, expect, it, vi } from "vitest";
import { CleanupDesk } from "./cleanup-desk.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { MEMORY_UPKEEP, NotesDesk } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };

// A test may take the tidy's own check of the person's notes out (`ignoreMine`), to prove the notes desk's floor under it holds alone.
const check = vi.hoisted(() => ({ ignoreMine: false }));
vi.mock("@sylo/loop/cleanup", async (original) => {
  const real = await original<typeof import("@sylo/loop/cleanup")>();
  return {
    ...real,
    checkCleanup: (...args: Parameters<typeof real.checkCleanup>) =>
      real.checkCleanup(args[0], check.ignoreMine ? args[1].map((fact) => ({ ...fact, mine: false })) : args[1], args[2]),
  };
});

const SAID = Date.UTC(2026, 7, 1, 9, 0, 0);
const NOW = Date.UTC(2026, 9, 21, 9, 0, 0);
const WEEK = 7 * 24 * 60 * 60_000;

interface Shown {
  i: number;
  text: string;
  day?: string;
  mine?: boolean;
}

function shownOf(user: string): Shown[] {
  return JSON.parse(user.match(/<facts>\n(.*?)\n<\/facts>/su)?.[1] ?? "[]") as Shown[];
}

/** One pair a check call of replacements asked about: the newer fact's words and the older one's. */
interface Asked {
  readonly later: string;
  readonly earlier: string;
}

interface Rig {
  readonly desk: CleanupDesk;
  readonly store: PlainStore;
  readonly asked: Shown[][];
  /** The check calls, each the pairs it asked about. */
  readonly checks: Asked[][];
  readonly wrote: number[];
  readonly booked: number[];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly flags: {
    ready: boolean;
    busy: boolean;
    /** Whether the account's day has room: the model's guard sends nothing once it has none. */
    allowed: boolean;
    setting: KeepingRead;
    model: LabelModel | undefined;
    cost: number;
    /** The check call's verdict on a pair: every pair is accepted unless a test says otherwise. */
    accept: (pair: Asked) => boolean;
    /** Runs while a call is out. */
    beforeCall?: () => Promise<void>;
  };
  readonly clock: { at: number };
  readonly wakes: number[];
  readonly note: (id: number) => Promise<Note | undefined>;
}

/** The answer by the position of each text in the batch: `merge(texts)` gives `{merge, retire}` as JSON. */
type Answerer = (shown: Shown[], call: number) => { merge?: unknown[]; retire?: unknown[] } | string | undefined;

/** `lab`: the tidy writes through the notes desk's step as the memory's upkeep, as it does in the object, with the lab's `oneNote` floor in force. */
async function withRig<T>(name: string, answer: Answerer, run: (rig: Rig) => Promise<T>, lab = false, today?: () => number): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const asked: Rig["asked"] = [];
    const checks: Rig["checks"] = [];
    const wrote: number[] = [];
    const booked: number[] = [];
    const wakes: number[] = [];
    const logs: Rig["logs"] = [];
    const clock = { at: NOW };
    let calls = 0;
    const model: LabelModel = async ({ user }): Promise<LabelAnswer> => {
      if (!flags.allowed) {
        return DAY_SPENT;
      }
      booked.push(flags.cost);
      await flags.beforeCall?.();
      const ops = user.match(/<ops>\n(.*?)\n<\/ops>/su)?.[1];
      if (ops !== undefined) {
        const lines = ops.split("\n").map((line) => JSON.parse(line) as { i: number; later: { text: string }; earlier: { text: string }[] });
        const pairs = lines.map((line) => ({ later: line.later.text, earlier: line.earlier[0]?.text ?? "" }));
        checks.push(pairs);
        const verdicts = lines.map((line, at) => ({ i: line.i, ok: flags.accept(pairs[at] as Asked), why: "test" }));
        return { text: JSON.stringify({ ops: verdicts }), costUsd: flags.cost };
      }
      const shown = shownOf(user);
      asked.push(shown);
      calls += 1;
      const given = answer(shown, calls);
      if (given === undefined) {
        return { costUsd: flags.cost };
      }
      return { text: typeof given === "string" ? given : JSON.stringify({ merge: [], retire: [], ...given }), costUsd: flags.cost };
    };
    const flags: Rig["flags"] = { ready: true, busy: false, allowed: true, setting: { state: "default" }, model, cost: 0.0001, accept: () => true };
    const notesDesk = lab
      ? new NotesDesk({
          storage: state.storage,
          notes: store.notes,
          keeping: async () => ({ state: "default" }),
          now: () => clock.at,
          ready: () => true,
          broadcast: () => undefined,
          sendTo: () => undefined,
          rekey: () => undefined,
          serialize: (task) => task(),
          changed: () => undefined,
          failed: (error) => {
            throw error instanceof Error ? error : new Error("failed");
          },
          keepAlive: () => undefined,
          oneNote: () => true,
          supersedes: () => true,
        })
      : undefined;
    const desk = new CleanupDesk({
      log: (event, fields) => {
        logs.push({ event, fields });
      },
      storage: state.storage,
      notes: store.notes,
      step: (task) => (notesDesk === undefined ? task(store.notes) : notesDesk.announcing(MEMORY_UPKEEP).step(task)),
      serialize: (task) => task(),
      keeping: async () => flags.setting,
      model: () => flags.model,
      ready: () => flags.ready,
      busy: () => flags.busy,
      wakeAt: (at) => void wakes.push(at),
      wrote: () => void wrote.push(clock.at),
      failed: (error) => {
        throw error instanceof Error ? error : new Error("failed");
      },
      now: () => clock.at,
      ...(today === undefined ? {} : { today }),
    });
    return run({
      desk,
      store,
      asked,
      checks,
      wrote,
      booked,
      logs,
      flags,
      clock,
      wakes,
      note: async (id) => (await store.notes.list({ limit: 5000 })).find((note) => note.id === id),
    });
  });
}

/** The position in a batch of the fact with these words. */
const placeOf = (shown: Shown[], text: string): number => shown.findIndex((each) => each.text === text);

describe("the weekly tidy", () => {
  // Breaks if the tidy reads the day from the object's clock and not the person's day: a local dev clock set to a memory set's year would then see its plans as past.
  it("reads the day it is from the person's day where it is set apart from the clock, and keeps a plan that is still to come on it", async () => {
    const day = Date.UTC(2023, 4, 20, 9, 0, 0);
    await withRig(
      "cleanup-today",
      (shown) => ({ retire: [{ i: placeOf(shown, "Has a flight to Tokyo next week."), why: "past" }] }),
      async (rig) => {
        const trip = await rig.store.notes.add("Has a flight to Tokyo next week.", day, { outside: false, by: "sylo", day: "2023-05-18" });
        for (let n = 0; n < 3; n += 1) {
          await rig.store.notes.add(`Other thing ${n} entirely.`, day, { outside: false, by: "sylo" });
        }
        await rig.desk.alarm();
        expect(rig.asked.length).toBeGreaterThan(0);
        expect((await rig.note(trip.id))?.faded).not.toBe(true);
      },
      false,
      () => day,
    );
  });

  it("archives a duplicate and a plan long past, keeps the rest, and logs counts without a word", async () => {
    await withRig(
      "cleanup-basic",
      (shown) => ({
        merge: [{ keep: placeOf(shown, "Lives in Austin, Texas."), drop: [placeOf(shown, "You live in Austin.")] }],
        retire: [
          { i: placeOf(shown, "Is flying to Tokyo next week."), why: "past", until: "2026-08-08" },
          { i: placeOf(shown, "Works at Acme."), why: "replaced", by: placeOf(shown, "Works at Zed.") },
        ],
      }),
      async (rig) => {
        const keep = await rig.store.notes.add("Lives in Austin, Texas.", SAID, { outside: false, by: "sylo" });
        const dup = await rig.store.notes.add("You live in Austin.", SAID, { outside: false, by: "sylo" });
        const trip = await rig.store.notes.add("Is flying to Tokyo next week.", SAID, { outside: false, by: "sylo" });
        const old = await rig.store.notes.add("Works at Acme.", SAID, { outside: false, by: "sylo" });
        const job = await rig.store.notes.add("Works at Zed.", SAID + 40 * 86_400_000, { outside: false, by: "sylo" });
        const taste = await rig.store.notes.add("Likes sushi.", SAID, { outside: false, by: "sylo" });
        await rig.desk.alarm();
        const state = async (id: number) => (await rig.note(id))?.faded === true;
        expect([await state(keep.id), await state(dup.id), await state(trip.id), await state(old.id), await state(job.id), await state(taste.id)]).toEqual([
          false,
          true,
          true,
          true,
          false,
          false,
        ]);
        expect(rig.wrote).toHaveLength(1);
        const log = rig.logs.find(({ event }) => event === "memory.cleanup")?.fields;
        // Two calls: the batch, and the check of the replacement, which asked about that one pair alone.
        expect(log).toMatchObject({ outcome: "done", calls: 2, sent: 6, merged: 1, retired_past: 1, retired_replaced: 1 });
        expect(rig.checks).toEqual([[{ later: "Works at Zed.", earlier: "Works at Acme." }]]);
        expect(JSON.stringify(rig.logs)).not.toContain("Austin");
        expect(rig.booked).toHaveLength(2);
      },
    );
  });

  it("archives a replacement only on the check call's yes, and asks no check when the pass has no call left for it", async () => {
    const replace = (shown: Shown[]) => ({
      retire: [{ i: placeOf(shown, "Prefers oat milk."), why: "replaced", by: placeOf(shown, "Stopped drinking coffee.") }],
    });
    const facts = async (rig: Rig, extra = 0) => {
      const coffee = [{ name: "Coffee", kind: "concept" as const }];
      const milk = await rig.store.notes.add("Prefers oat milk.", SAID, { outside: false, by: "sylo", about: coffee });
      await rig.store.notes.add("Stopped drinking coffee.", SAID + 40 * 86_400_000, { outside: false, by: "sylo", about: coffee });
      for (let n = 0; n < 6 + extra; n += 1) {
        await rig.store.notes.add(`Other thing ${n} entirely.`, SAID, { outside: false, by: "sylo" });
      }
      return milk;
    };
    // Breaks if a replacement is written without the check's yes: the check says no, and the taste stays.
    await withRig("cleanup-check-no", replace, async (rig) => {
      rig.flags.accept = () => false;
      const milk = await facts(rig);
      await rig.desk.alarm();
      expect(rig.checks).toEqual([[{ later: "Stopped drinking coffee.", earlier: "Prefers oat milk." }]]);
      expect((await rig.note(milk.id))?.faded).toBeUndefined();
      expect(rig.logs.find(({ event }) => event === "memory.cleanup")?.fields).toMatchObject({ calls: 2, retired_replaced: 0, rejected: 1 });
    });
    // Breaks if the check goes past the pass's calls: with the store four batches long and the pair in the last (Coffee sorts after Aaa), that batch
    // has no call of the pass left for a check, so its replacement waits (nothing written) and the pass makes CLEANUP_MAX_CALLS calls in all.
    await withRig("cleanup-check-last", replace, async (rig) => {
      for (let n = 0; n < CLEANUP_BATCH * 3; n += 1) {
        await rig.store.notes.add(`A ${String(n).padStart(3, "0")} filler fact.`, SAID, {
          outside: false,
          by: "sylo",
          about: [{ name: "Aaa", kind: "interest" }],
        });
      }
      const milk = await facts(rig);
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(CLEANUP_MAX_CALLS);
      expect(rig.checks).toEqual([]);
      expect((await rig.note(milk.id))?.faded).toBeUndefined();
    });
  });

  it("never archives a fact the person wrote or pinned, even when the model asks, and a fact of theirs may keep a duplicate", async () => {
    await withRig(
      "cleanup-mine",
      (shown) => ({
        merge: [{ keep: placeOf(shown, "Lives in Austin."), drop: [placeOf(shown, "Lives in Austin, Texas."), placeOf(shown, "You live in Austin.")] }],
        retire: [{ i: placeOf(shown, "Is flying to Tokyo next week."), why: "past" }],
      }),
      async (rig) => {
        const mine = await rig.store.notes.add("Lives in Austin.", SAID, { outside: false, by: "you" });
        const sameButMine = await rig.store.notes.add("Lives in Austin, Texas.", SAID, { outside: false, by: "you" });
        const dup = await rig.store.notes.add("You live in Austin.", SAID, { outside: false, by: "sylo" });
        const trip = await rig.store.notes.add("Is flying to Tokyo next week.", SAID, { outside: false, by: "you" });
        for (let n = 0; n < 8; n += 1) {
          await rig.store.notes.add(`Other thing ${n} entirely.`, SAID, { outside: false, by: "sylo" });
        }
        await rig.desk.alarm();
        expect((await rig.note(mine.id))?.faded).toBeUndefined();
        expect((await rig.note(sameButMine.id))?.faded).toBeUndefined();
        expect((await rig.note(trip.id))?.faded).toBeUndefined();
        expect((await rig.note(dup.id))?.faded).toBe(true);
        // The person's own are shown, marked, so they can keep a duplicate.
        expect(rig.asked[0]?.filter((each) => each.mine === true)).toHaveLength(3);
      },
    );
  });

  it("sends no sensitive fact, no archived one and nothing under a topic the person leaves out", async () => {
    await withRig(
      "cleanup-sent",
      () => ({}),
      async (rig) => {
        rig.flags.setting = { state: "set", keeping: { remember: true, say: true, leaveOut: ["sailing"], at: SAID, version: 1 } };
        await rig.store.notes.add("Likes window seats.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Likes aisle seats.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Takes 20mg of sertraline daily.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Goes sailing on Sundays.", SAID, { outside: false, by: "sylo" });
        const gone = await rig.store.notes.add("Used to live in Lyon.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.edit(gone.id, gone.version, { faded: true }, SAID, "sylo");
        await rig.desk.alarm();
        expect(rig.asked.flat().map((each) => each.text)).toEqual(["Likes window seats.", "Likes aisle seats."]);
      },
    );
  });

  it("makes no change on an answer that is not the shape asked for, one that names a fact twice, or one that overreaches, and a fact edited meanwhile is passed over", async () => {
    await withRig(
      "cleanup-bad",
      (shown, call) => {
        if (call === 1) {
          return "I would archive the first one";
        }
        return { retire: shown.map((_, i) => ({ i, why: "past" })) };
      },
      async (rig) => {
        const notes: Note[] = [];
        for (let n = 0; n < 8; n += 1) {
          notes.push(await rig.store.notes.add(`Is flying to place ${n} next week.`, SAID, { outside: false, by: "sylo" }));
        }
        await rig.desk.alarm();
        const log = rig.logs.find(({ event }) => event === "memory.cleanup")?.fields;
        expect(log).toMatchObject({ calls: 1, unread: 1, merged: 0, retired_past: 0 });
        expect(rig.wrote).toEqual([]);
        // The next week the model answers every fact: more than a quarter of the batch, so none.
        rig.clock.at += WEEK;
        await rig.desk.alarm();
        expect(rig.logs.filter(({ event }) => event === "memory.cleanup")[1]?.fields).toMatchObject({ calls: 1, retired_past: 0, rejected: 8 });
        for (const note of notes) {
          expect((await rig.note(note.id))?.faded).toBeUndefined();
        }
      },
    );
    await withRig(
      "cleanup-stale",
      (shown) => ({ retire: [{ i: placeOf(shown, "Is flying to Tokyo next week."), why: "past", until: "2026-08-08" }] }),
      async (rig) => {
        const trip = await rig.store.notes.add("Is flying to Tokyo next week.", SAID, { outside: false, by: "sylo" });
        for (let n = 0; n < 7; n += 1) {
          await rig.store.notes.add(`Other thing ${n} entirely.`, SAID, { outside: false, by: "sylo" });
        }
        // The person edits it while the call is out: the version the pass read is no longer the note's.
        rig.flags.beforeCall = async () => {
          await rig.store.notes.edit(trip.id, trip.version, { text: "Is flying to Tokyo next week, then Osaka." }, SAID, "you");
        };
        await rig.desk.alarm();
        expect((await rig.note(trip.id))?.faded).toBeUndefined();
        expect(rig.logs.find(({ event }) => event === "memory.cleanup")?.fields).toMatchObject({ stale: 1, retired_past: 0 });
      },
    );
  });

  it("runs once a week, sets the next alarm for a week on, and goes on from where a pass stopped", async () => {
    await withRig(
      "cleanup-weekly",
      () => ({}),
      async (rig) => {
        const total = CLEANUP_BATCH * CLEANUP_MAX_CALLS + 30;
        for (let n = 0; n < total; n += 1) {
          await rig.store.notes.add(`Fact number ${n} about a thing.`, SAID, { outside: false, by: "sylo" });
        }
        await rig.desk.alarm();
        // At most the pass's calls, then nothing until the week is out.
        expect(rig.asked).toHaveLength(CLEANUP_MAX_CALLS);
        const seen = rig.asked.flat().length;
        expect(seen).toBeLessThanOrEqual(total);
        expect(rig.wakes.at(-1)).toBe(NOW + WEEK);
        rig.clock.at += WEEK - 1000;
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(CLEANUP_MAX_CALLS);
        rig.clock.at += 1000;
        await rig.desk.alarm();
        expect(rig.asked.length).toBeGreaterThan(CLEANUP_MAX_CALLS);
        // The second pass starts after the last fact of the first: no fact is asked about twice before the rest have been.
        const again = new Set(
          rig.asked
            .slice(0, CLEANUP_MAX_CALLS)
            .flat()
            .map((each) => each.text),
        );
        for (const each of rig.asked[CLEANUP_MAX_CALLS] ?? []) {
          expect(again.has(each.text)).toBe(false);
        }
      },
    );
  });

  it("makes no call while the object is busy, the day's ceiling is reached, Remember is off, no model is set or the keys are not held, and tries again later", async () => {
    await withRig(
      "cleanup-held",
      () => ({}),
      async (rig) => {
        await rig.store.notes.add("Likes window seats.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Likes aisle seats.", SAID, { outside: false, by: "sylo" });
        rig.flags.busy = true;
        await rig.desk.alarm();
        expect(rig.asked).toEqual([]);
        expect(rig.wakes.at(-1)).toBe(NOW + 30 * 60_000);
        rig.flags.busy = false;
        rig.flags.allowed = false;
        await rig.desk.alarm();
        expect(rig.asked).toEqual([]);
        rig.flags.allowed = true;
        rig.flags.setting = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: SAID, version: 1 } };
        await rig.desk.alarm();
        expect(rig.asked).toEqual([]);
        rig.flags.setting = { state: "default" };
        const original = rig.flags.model;
        rig.flags.model = undefined;
        await rig.desk.alarm();
        expect(rig.asked).toEqual([]);
        rig.flags.ready = false;
        await rig.desk.alarm();
        expect(rig.asked).toEqual([]);
        rig.flags.ready = true;
        rig.flags.model = original;
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(1);
      },
    );
  });

  // Breaks if the tidy keeps a day of its own again: it stopped after $0.004 or six calls a UTC day, its pass cut short.
  it("keeps no day of its own: a pass goes through its batches whatever it costs, and ends spent while the account's guard sends nothing", async () => {
    await withRig(
      "cleanup-day",
      () => ({}),
      async (rig) => {
        rig.flags.cost = 0.0025;
        for (let n = 0; n < CLEANUP_BATCH * 3; n += 1) {
          await rig.store.notes.add(`Fact number ${n} about a thing.`, SAID, { outside: false, by: "sylo" });
        }
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(3);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "done", calls: 3 });
        rig.flags.allowed = false;
        rig.clock.at += 8 * 86_400_000;
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(3);
        expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "spent", calls: 0 });
        expect(rig.wakes.at(-1)).toBe(rig.clock.at + 30 * 60_000);
        rig.flags.allowed = true;
        rig.clock.at += 30 * 60_000;
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(6);
      },
    );
  });

  it("passes over a batch the model could not answer three times, with its facts as they were", async () => {
    await withRig(
      "cleanup-fail",
      () => undefined,
      async (rig) => {
        await rig.store.notes.add("Likes window seats.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Likes aisle seats.", SAID, { outside: false, by: "sylo" });
        await rig.desk.alarm();
        await rig.desk.alarm();
        await rig.desk.alarm();
        expect(rig.asked).toHaveLength(3);
        expect(rig.wrote).toEqual([]);
        expect(rig.logs.filter(({ event }) => event === "memory.cleanup").map(({ fields }) => fields.outcome)).toEqual(["failed", "failed", "done"]);
      },
    );
  });
});

describe("the weekly tidy never archives a note the person's words asked for", () => {
  const dentistOriginal = "The dentist appointment is next Tuesday at 2 pm";
  const dentistReworded = "I have a dentist appointment next Tuesday at 2 pm";
  const twelveK = (shown: Shown[]) => ({ merge: [{ keep: placeOf(shown, dentistReworded), drop: [placeOf(shown, dentistOriginal)] }] });
  const addPair = async (rig: Rig, by: "you" | "sylo") => {
    const original = await rig.store.notes.add(dentistOriginal, SAID, { outside: false, by });
    const reworded = await rig.store.notes.add(dentistReworded, SAID + 1000, { outside: false, by });
    for (let n = 0; n < 6; n += 1) {
      await rig.store.notes.add(`Other thing ${n} entirely.`, SAID, { outside: false, by: "sylo" });
    }
    return { original, reworded };
  };

  it("P10-b: the model names the asked note and its rewording as one fact, and both are kept and read by number", async () => {
    await withRig(
      "cleanup-12k",
      twelveK,
      async (rig) => {
        const { original, reworded } = await addPair(rig, "you");
        await rig.desk.alarm();
        expect((await rig.note(original.id))?.faded).toBeUndefined();
        expect((await rig.note(reworded.id))?.faded).toBeUndefined();
        expect(await rig.note(original.id)).toMatchObject({ text: dentistOriginal });
        expect(rig.logs.find(({ event }) => event === "memory.cleanup")?.fields).toMatchObject({ merged: 0, rejected: 1 });
      },
      true,
    );
  });

  it("P10-b: with the tidy's own check of the person's notes taken out, the notes desk's floor still refuses, and the log counts it", async () => {
    check.ignoreMine = true;
    try {
      await withRig(
        "cleanup-12k-floor",
        twelveK,
        async (rig) => {
          const { original, reworded } = await addPair(rig, "you");
          await rig.desk.alarm();
          expect((await rig.note(original.id))?.faded).toBeUndefined();
          expect((await rig.note(reworded.id))?.faded).toBeUndefined();
          expect(rig.logs.find(({ event }) => event === "memory.cleanup")?.fields).toMatchObject({ merged: 0, refused: 1, rejected: 0 });
          expect(JSON.stringify(rig.logs)).not.toMatch(/dentist/iu);
        },
        true,
      );
    } finally {
      check.ignoreMine = false;
    }
  });

  it("P10-c: two duplicates your Sylo kept on its own are still merged, the duplicate faded", async () => {
    await withRig(
      "cleanup-sylo-own",
      twelveK,
      async (rig) => {
        const { original, reworded } = await addPair(rig, "sylo");
        await rig.desk.alarm();
        expect((await rig.note(original.id))?.faded).toBe(true);
        expect((await rig.note(reworded.id))?.faded).toBeUndefined();
        expect(rig.logs.find(({ event }) => event === "memory.cleanup")?.fields).toMatchObject({ merged: 1, refused: 0 });
      },
      true,
    );
  });
});

describe("the weekly tidy forced by the bench's dev route", () => {
  // Breaks if a forced pass waits for the week: three simulated months of weekly tidies run in one real day.
  it("runs now, inside the week, and answers what it did in counts alone", async () => {
    await withRig(
      "cleanup-forced",
      (shown) => ({ merge: [{ keep: placeOf(shown, "Lives in Austin, Texas."), drop: [placeOf(shown, "You live in Austin.")] }] }),
      async (rig) => {
        await rig.store.notes.add("Lives in Austin, Texas.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Likes sushi.", SAID, { outside: false, by: "sylo" });
        await rig.desk.alarm();
        const calls = rig.asked.length;
        expect(calls).toBe(1);
        const dup = await rig.store.notes.add("You live in Austin.", SAID, { outside: false, by: "sylo" });
        rig.flags.cost = 0.01;
        expect(await rig.desk.forced()).toEqual({ outcome: "done", looked: 3, merged: 1, past: 0, replaced: 0, refused: 0, rejected: 0 });
        expect((await rig.note(dup.id))?.faded).toBe(true);
        for (let again = 0; again < 7; again += 1) {
          expect((await rig.desk.forced()).outcome, `pass ${again + 2}`).toBe("done");
        }
        expect(rig.asked.length).toBe(calls + 8);
        // What it spent is booked by the account's guard.
        expect(rig.booked.length).toBe(calls + 8);
        expect(JSON.stringify(rig.logs.filter(({ event }) => event === "memory.cleanup").map(({ fields }) => fields.forced))).toBe(
          JSON.stringify([undefined, true, true, true, true, true, true, true, true]),
        );
      },
    );
  });

  // Breaks if the tidy holds its check of a replacement to a day of its own: the bench runs 13 forced tidies in one real day, and a replacement proposed
  // after the day's sixth call would be refused unchecked.
  it("checks a replacement in a forced pass past what were the day's calls", async () => {
    const coffee = [{ name: "Coffee", kind: "concept" as const }];
    const facts = async (rig: Rig) => {
      const milk = await rig.store.notes.add("Prefers oat milk.", SAID, { outside: false, by: "sylo", about: coffee });
      await rig.store.notes.add("Stopped drinking coffee.", SAID + 40 * 86_400_000, { outside: false, by: "sylo", about: coffee });
      for (let n = 0; n < 6; n += 1) {
        await rig.store.notes.add(`Other thing ${n} entirely.`, SAID, { outside: false, by: "sylo" });
      }
      return milk;
    };
    const replace = (shown: Shown[]) => ({
      retire: [{ i: placeOf(shown, "Prefers oat milk."), why: "replaced", by: placeOf(shown, "Stopped drinking coffee.") }],
    });
    await withRig("cleanup-forced-check-ceiling", replace, async (rig) => {
      const milk = await facts(rig);
      expect(await rig.desk.forced()).toMatchObject({ outcome: "done", replaced: 1, rejected: 0 });
      expect(rig.checks).toHaveLength(1);
      expect((await rig.note(milk.id))?.faded).toBe(true);
    });
    // The seventh forced pass of the real day: the first six make one call each and propose nothing, six calls booked.
    await withRig(
      "cleanup-forced-check-seventh",
      (shown, call) => (call >= 7 ? replace(shown) : {}),
      async (rig) => {
        const milk = await facts(rig);
        for (let n = 0; n < 6; n += 1) {
          expect((await rig.desk.forced()).outcome).toBe("done");
        }
        expect(rig.booked).toHaveLength(6);
        expect(await rig.desk.forced()).toMatchObject({ outcome: "done", replaced: 1, rejected: 0 });
        expect(rig.checks).toHaveLength(1);
        expect((await rig.note(milk.id))?.faded).toBe(true);
      },
    );
  });

  // Breaks if a forced pass calls the model while a turn works, or gives up at once rather than waiting the turn out.
  it("waits out a busy object, and says busy when it never clears", async () => {
    await withRig(
      "cleanup-forced-busy",
      () => ({}),
      async (rig) => {
        await rig.store.notes.add("Likes window seats.", SAID, { outside: false, by: "sylo" });
        await rig.store.notes.add("Likes aisle seats.", SAID, { outside: false, by: "sylo" });
        rig.flags.busy = true;
        expect((await rig.desk.forced({ waitMs: 30, pollMs: 5 })).outcome).toBe("busy");
        expect(rig.asked).toEqual([]);
        setTimeout(() => {
          rig.flags.busy = false;
        }, 20);
        expect((await rig.desk.forced({ waitMs: 5_000, pollMs: 5 })).outcome).toBe("done");
        expect(rig.asked).toHaveLength(1);
      },
    );
  });
});
