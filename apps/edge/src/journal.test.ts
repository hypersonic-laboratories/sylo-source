// The journal desk in workerd, over the plaintext store: what each seam's telling makes of an entry, that none holds a note's words or a model's
// prose, that a connector entry waits for the outcome, the first backfill, the day's pruning and the zone, and that
// nothing the desk logs says what an entry is.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ApprovedAction } from "@sylo/cli/approval";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { InOrder } from "./in-order.ts";
import { entryOf, JournalDesk, localDay, paramsOf, refOf } from "./journal.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const DAY = "2026-10-16";

interface World {
  readonly desk: JournalDesk;
  readonly store: PlainStore;
  readonly frames: ServerFrame[];
  readonly logs: [LogEvent, LogFields][];
  readonly failures: unknown[];
  readonly clock: { now: number; zone: string | undefined; ready: boolean; changed: number };
  /** Waits for everything the desk queued. */
  settle(): Promise<void>;
  entries(day?: string): Promise<
    {
      readonly id: string;
      readonly kind: string;
      readonly p?: Record<string, unknown>;
      readonly ref?: Record<string, unknown>;
      readonly day: string;
      readonly at: number;
    }[]
  >;
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`journal-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const order = new InOrder();
    const frames: ServerFrame[] = [];
    const logs: [LogEvent, LogFields][] = [];
    const failures: unknown[] = [];
    const clock = { now: NOW, zone: undefined as string | undefined, ready: true, changed: 0 };
    const desk = new JournalDesk({
      journal: store.journal,
      runs: store.runs,
      kv: state.storage.kv,
      now: () => clock.now,
      zone: async () => clock.zone,
      ready: () => clock.ready,
      serialize: (task) => order.run(task),
      broadcast: (frame) => void frames.push(frame),
      changed: () => {
        clock.changed += 1;
      },
      failed: (error) => void failures.push(error),
      log: (event, fields) => void logs.push([event, fields]),
    });
    await use({
      desk,
      store,
      frames,
      logs,
      failures,
      clock,
      settle: () => order.run(async () => undefined),
      entries: async (day = DAY) => (await store.journal.entries(day, undefined, 100)).entries.map((entry) => ({ ...entry })).reverse(),
    });
  });
}

const sendAction: ApprovedAction = {
  kind: "send",
  connection: "conn-1",
  run: "turn-1",
  members: { to: ["ana@example.com", "bo@example.com", "cy@example.com"], subject: "Lunch on Friday", text: "BODY-CANARY the whole message" },
};

describe("what a draft makes of an entry", () => {
  it("makes params of text the protocol allows, within 480 code points, and a count within its range", () => {
    expect(paramsOf({ title: "  Two\nlines \u0007 here  ", subject: "", n: 3 })).toEqual({ title: "Two lines here", n: 3 });
    expect(paramsOf({ title: "x".repeat(300) })).toEqual({ title: "x".repeat(120) });
    expect(paramsOf({ n: -1 })).toBeUndefined();
    expect(paramsOf({ n: 1_000_001 })).toBeUndefined();
    expect(paramsOf({ n: 1.5 })).toBeUndefined();
    expect(paramsOf(undefined)).toBeUndefined();
    const crowded = paramsOf({ title: "t".repeat(120), subject: "s".repeat(120), topic: "o".repeat(120), query: "q".repeat(120), provider: "p".repeat(120) });
    expect(Object.values(crowded ?? {}).reduce((sum: number, value) => sum + [...String(value)].length, 0)).toBe(480);
    expect(crowded).not.toHaveProperty("provider");
  });

  it("keeps a ref of ids that fit and a note by its number from 1, and the thread only when it is one", () => {
    expect(refOf({ run: "run-1", routine: "bad id", card: "c".repeat(65), todo: "t_1", note: 4 }, "side-1")).toEqual({
      run: "run-1",
      todo: "t_1",
      note: 4,
      thread: "side-1",
    });
    expect(refOf({ note: 0 }, undefined)).toBeUndefined();
    expect(refOf({ note: 1.5 }, "not a thread")).toBeUndefined();
    expect(entryOf({ kind: "task.started", thread: "bad thread!" }, 5, DAY)).toEqual({ at: 5, day: DAY, kind: "task.started" });
    expect(entryOf({ kind: "task.started", thread: "side-1" }, 5, DAY)).toMatchObject({ thread: "side-1", ref: { thread: "side-1" } });
  });

  it("counts a day in the person's zone, UTC until one is known", () => {
    const late = Date.UTC(2026, 9, 16, 23, 30);
    expect(localDay(late, undefined)).toBe("2026-10-16");
    expect(localDay(late, "Asia/Tokyo")).toBe("2026-10-17");
    expect(localDay(late, "America/Los_Angeles")).toBe("2026-10-16");
    expect(localDay(Date.UTC(2026, 9, 16, 3, 0), "America/Los_Angeles")).toBe("2026-10-15");
  });
});

describe("the desk", () => {
  it("writes an entry, tells every connection it and then the counts, once each, and asks for the outbox", async () => {
    await inWorld(async (world) => {
      world.desk.write({ kind: "task.started", ref: { run: "run-1" }, p: { title: "Finding flights" } });
      world.desk.write({ kind: "memory.recalled", p: { subject: "Ana", n: 1 } });
      await world.settle();
      expect(world.frames.map((frame) => frame.type)).toEqual(["journal_entry", "journal", "journal_entry", "journal"]);
      expect(world.frames[1]).toEqual({ type: "journal", today: DAY, count: 1, notable: 1, newestAt: NOW });
      expect(world.frames[3]).toEqual({ type: "journal", today: DAY, count: 2, notable: 1, newestAt: NOW });
      expect(world.frames[0]).toMatchObject({ entry: { id: "j1", kind: "task.started", day: DAY, ref: { run: "run-1" }, p: { title: "Finding flights" } } });
      expect(world.clock.changed).toBe(2);
      // A change that moves none of the counts' members tells nothing more.
      await world.desk.tell();
      expect(world.frames).toHaveLength(4);
    });
  });

  it("counts the day in the zone a device reported, then the book's, UTC before either", async () => {
    await inWorld(async (world) => {
      world.clock.now = Date.UTC(2026, 9, 16, 23, 30);
      world.desk.write({ kind: "task.started", p: { title: "A" } });
      await world.settle();
      expect((await world.entries("2026-10-16")).map((entry) => entry.p?.title)).toEqual(["A"]);
      world.desk.zoneReported("Not/AZone");
      world.desk.write({ kind: "task.started", p: { title: "B" } });
      await world.settle();
      expect((await world.entries("2026-10-16")).map((entry) => entry.p?.title)).toEqual(["A", "B"]);
      world.desk.zoneReported("Asia/Tokyo");
      world.desk.write({ kind: "task.started", p: { title: "C" } });
      await world.settle();
      expect((await world.entries("2026-10-17")).map((entry) => entry.p?.title)).toEqual(["C"]);
    });
    await inWorld(async (world) => {
      world.clock.now = Date.UTC(2026, 9, 16, 23, 30);
      world.clock.zone = "Asia/Tokyo";
      world.desk.write({ kind: "task.started", p: { title: "From the book" } });
      await world.settle();
      expect((await world.entries("2026-10-17")).map((entry) => entry.p?.title)).toEqual(["From the book"]);
    });
  });

  it("fixes the day an entry is written in, never recomputing it", async () => {
    await inWorld(async (world) => {
      world.desk.write({ kind: "task.started", p: { title: "Early" } });
      await world.settle();
      world.desk.zoneReported("Pacific/Auckland");
      expect((await world.entries(DAY)).map((entry) => entry.p?.title)).toEqual(["Early"]);
    });
  });

  it("drops what a full day has no room for, saying so by a count and a code, and still tells what it wrote", async () => {
    await inWorld(async (world) => {
      for (let each = 0; each < 200; each++) {
        await world.store.journal.append({ at: NOW - 1000, day: DAY, kind: "task.started", p: { title: `T${each}` } });
      }
      world.desk.write({ kind: "memory.recalled", p: { subject: "Ana", n: 1 } });
      world.desk.write({ kind: "task.finished", p: { title: "Last" } });
      await world.settle();
      expect(world.logs.filter(([event]) => event === "journal.dropped")).toEqual([["journal.dropped", { count: 1, code: "full" }]]);
      expect(world.frames.filter((frame) => frame.type === "journal_entry")).toHaveLength(1);
      expect((await world.store.journal.counts(DAY)).count).toBe(201);
    });
  });

  it("reports a store that fails and goes on with the entries after it", async () => {
    await inWorld(async (world) => {
      world.desk.write({ kind: "task.started", p: { title: "Fine" } });
      await world.settle();
      const real = world.store.journal.append.bind(world.store.journal);
      let failed = false;
      world.store.journal.append = async (entry) => {
        if (!failed) {
          failed = true;
          throw new Error("storage unavailable");
        }
        return real(entry);
      };
      world.desk.write({ kind: "task.started", p: { title: "Lost" } });
      world.desk.write({ kind: "task.started", p: { title: "After" } });
      await world.settle();
      expect(world.failures).toHaveLength(1);
      expect((await world.entries()).map((entry) => entry.p?.title)).toEqual(["Fine", "After"]);
      expect(world.logs).toContainEqual(["journal.unwritten", { count: 1, code: "failed" }]);
    });
  });
});

describe("memory", () => {
  it("names the subjects and topic of the notes your Sylo changed and refers to one by its number, never holding a word of a note", async () => {
    await inWorld(async (world) => {
      const note = { id: 7, about: [{ name: "Ana", kind: "person" as const }], topic: "Work", text: "WORDS-CANARY she moved to Lisbon" };
      world.desk.noted("memory.added", [note]);
      world.desk.noted("memory.edited", [note], "side-1");
      world.desk.noted("memory.deleted", [note]);
      world.desk.noted("memory.deleted", [{ id: 8 }, { id: 9 }, { id: 10 }]);
      world.desk.noted("memory.deleted", [{ id: 11 }], undefined, "outdated");
      world.desk.noted("memory.added", []);
      await world.settle();
      const entries = await world.entries();
      expect(entries.map(({ kind, p, ref }) => ({ kind, p, ref }))).toEqual([
        { kind: "memory.added", p: { subject: "Ana", topic: "Work" }, ref: { note: 7 } },
        { kind: "memory.edited", p: { subject: "Ana", topic: "Work" }, ref: { note: 7, thread: "side-1" } },
        { kind: "memory.deleted", p: { subject: "Ana" }, ref: { note: 7 } },
        { kind: "memory.deleted", p: { n: 3 }, ref: undefined },
        { kind: "memory.deleted", p: { reason: "outdated" }, ref: { note: 11 } },
      ]);
      expect(JSON.stringify([entries, world.frames, world.logs])).not.toContain("WORDS-CANARY");
    });
  });
});

describe("runs", () => {
  it("write a start with the run's own title and an ending that finds the title again, even after a restart", async () => {
    await inWorld(async (world) => {
      world.desk.runStarted({ runId: "run-1", title: "Finding flights", thread: "side-1" });
      world.desk.runEnded("run-1", "done");
      world.desk.runStarted({ runId: "run-2", title: "Booking" });
      world.desk.runEnded("run-2", "failed", "I got stuck");
      world.desk.runEnded("run-3", "stopped");
      // A run the desk never saw start, as after a restart: its title is in the run's record.
      await world.store.runs.put({ runId: "run-4", kind: "working", status: "running", startedAt: NOW - 5000, title: "Before the restart" });
      world.desk.runEnded("run-4", "stopped");
      await world.settle();
      const entries = await world.entries();
      expect(entries.map(({ kind, p, ref }) => ({ kind, p, ref }))).toEqual([
        { kind: "task.started", p: { title: "Finding flights" }, ref: { run: "run-1", thread: "side-1" } },
        { kind: "task.finished", p: { title: "Finding flights" }, ref: { run: "run-1", thread: "side-1" } },
        { kind: "task.started", p: { title: "Booking" }, ref: { run: "run-2" } },
        { kind: "task.failed", p: { title: "Booking", reason: "I got stuck" }, ref: { run: "run-2" } },
        { kind: "task.stopped", p: { title: "Before the restart" }, ref: { run: "run-4" } },
      ]);
      // A run with no title anywhere writes nothing and says so by a count.
      expect(world.logs).toContainEqual(["journal.unwritten", { count: 1, code: "no_run" }]);
    });
  });

  it("carry the emoji a task was started with on its start and its ending, and one not well formed on neither (rule 692)", async () => {
    await inWorld(async (world) => {
      world.desk.runStarted({ runId: "run-1", title: "Finding flights", emoji: "\u2708\uFE0F" });
      world.desk.runEnded("run-1", "done");
      world.desk.runStarted({ runId: "run-2", title: "Booking", emoji: "not an emoji" });
      world.desk.runEnded("run-2", "stopped");
      await world.settle();
      const entries = await world.entries();
      expect(entries.map(({ kind, p }) => ({ kind, p }))).toEqual([
        { kind: "task.started", p: { title: "Finding flights", emoji: "\u2708\uFE0F" } },
        { kind: "task.finished", p: { title: "Finding flights", emoji: "\u2708\uFE0F" } },
        { kind: "task.started", p: { title: "Booking" } },
        { kind: "task.stopped", p: { title: "Booking" } },
      ]);
    });
  });
});

describe("approvals and connectors", () => {
  const card = { cardId: "card-1", thread: "side-1" as string | undefined };

  it("write an approval entry from the settled action object alone, and a connector entry only once it is carried out", async () => {
    await inWorld(async (world) => {
      world.desk.cardSettled(card, { state: "declined" }, sendAction);
      world.desk.cardSettled(card, { state: "expired" }, sendAction);
      world.desk.cardSettled(card, { state: "approved", outcome: "failed" }, sendAction);
      world.desk.cardSettled(card, { state: "approved", outcome: "interrupted" }, sendAction);
      world.desk.cardSettled({ cardId: "card-2", thread: undefined }, { state: "approved", outcome: "done" }, sendAction);
      await world.settle();
      const entries = await world.entries();
      const act = "sending an email to ana@example.com and 2 more";
      expect(entries.map(({ kind, p, ref }) => ({ kind, p, ref }))).toEqual([
        { kind: "approval.declined", p: { act }, ref: { card: "card-1", thread: "side-1" } },
        { kind: "approval.expired", p: { act }, ref: { card: "card-1", thread: "side-1" } },
        { kind: "approval.given", p: { act, outcome: "It didn't go through" }, ref: { card: "card-1", thread: "side-1" } },
        // An interrupted action is not said to have failed: it may have taken effect.
        { kind: "approval.given", p: { act, outcome: "I couldn't tell if it went through" }, ref: { card: "card-1", thread: "side-1" } },
        { kind: "approval.given", p: { act, outcome: "Done" }, ref: { card: "card-2" } },
        { kind: "connector.sent", p: { to: "ana@example.com and 2 more", what: "Lunch on Friday" }, ref: { card: "card-2" } },
      ]);
      expect(JSON.stringify([entries, world.frames, world.logs])).not.toContain("BODY-CANARY");
    });
  });

  it("make each kind's params from its action object: what was paid and to whom, what was removed, who it was shared with, when an event is", async () => {
    await inWorld(async (world) => {
      world.clock.zone = "America/New_York";
      const done = { state: "approved", outcome: "done" } as const;
      const base = { connection: "conn-1", run: "turn-1" };
      world.desk.cardSettled(card, done, {
        ...base,
        kind: "purchase",
        members: { merchant: "Cafe Uno", amount: 450, currency: "USD", items: "A coffee", payment: "vault-card" },
      });
      world.desk.cardSettled(card, done, {
        ...base,
        kind: "event",
        members: { title: "Dentist", start: Date.UTC(2026, 9, 20, 18, 0), end: Date.UTC(2026, 9, 20, 19, 0) },
      });
      world.desk.cardSettled(card, done, { ...base, kind: "event", members: { title: "Dentist", start: 1, end: 2, target: "event-1" } });
      world.desk.cardSettled(card, done, { ...base, kind: "delete", members: { what: "message", items: ["m1", "m2"] } });
      world.desk.cardSettled(card, done, {
        ...base,
        kind: "share",
        members: { what: "file", items: ["f1"], with: ["ana@example.com", "bo@example.com"], access: "view" },
      });
      await world.settle();
      const entries = (await world.entries()).map(({ kind, p }) => ({ kind, p }));
      expect(entries).toEqual([
        { kind: "approval.given", p: { act: "paying Cafe Uno $4.50", outcome: "Done" } },
        { kind: "connector.purchase", p: { merchant: "Cafe Uno", amount: "$4.50", what: "A coffee" } },
        { kind: "approval.given", p: { act: "adding Dentist to your calendar", outcome: "Done" } },
        { kind: "connector.event", p: { what: "Dentist", when: "Oct 20, 2:00 PM" } },
        { kind: "approval.given", p: { act: "changing Dentist on your calendar", outcome: "Done" } },
        { kind: "connector.event", p: { what: "Dentist", when: "Dec 31, 7:00 PM" } },
        { kind: "approval.given", p: { act: "deleting 2 messages", outcome: "Done" } },
        { kind: "connector.deleted", p: { what: "2 messages" } },
        { kind: "approval.given", p: { act: "sharing 1 file", outcome: "Done" } },
        { kind: "connector.shared", p: { what: "1 file", who: "ana@example.com, bo@example.com" } },
      ]);
    });
  });

  it("write a connection by the provider's name and the level granted, never the account", async () => {
    await inWorld(async (world) => {
      world.desk.connection("connector.connected", "Google", "act");
      world.desk.connection("connector.connected", "Google", "unheard-of");
      world.desk.connection("connector.disconnected", "Google", "act");
      await world.settle();
      expect((await world.entries()).map(({ kind, p }) => ({ kind, p }))).toEqual([
        { kind: "connector.connected", p: { provider: "Google", what: "read it and act in it, with your yes" } },
        { kind: "connector.connected", p: { provider: "Google" } },
        { kind: "connector.disconnected", p: { provider: "Google" } },
      ]);
    });
  });
});

describe("to-dos", () => {
  const list = (items: readonly Record<string, unknown>[]) => ({ version: 1, catalog: 1, items, order: [], rest: {} }) as never;
  const todo = (id: string, more: Record<string, unknown> = {}) => ({ id, addedAt: 1, state: "todo", rest: {}, ...more });

  it("write what the person made or ticked by hand, and nothing for a starter seeded, a fact's tick or a parent derived done", async () => {
    await inWorld(async (world) => {
      const before = list([
        todo("t-aaaaaaaaaa", { title: "Call Dana" }),
        todo("t-bbbbbbbbbb", { starter: "import" }),
        todo("t-cccccccccc", { starter: "connect" }),
        todo("t-gggggggggg", { title: "Buy milk", name: "Buy oat milk" }),
      ]);
      const after = list([
        todo("t-aaaaaaaaaa", { title: "Call Dana", state: "done", doneAt: 2, by: "hand" }),
        todo("t-bbbbbbbbbb", { starter: "import", state: "done", doneAt: 2, by: "fact" }),
        todo("t-cccccccccc", { starter: "connect", state: "done", doneAt: 2, by: "derived" }),
        todo("t-dddddddddd", { starter: "routine" }),
        todo("t-eeeeeeeeee", { title: "Book the dentist" }),
        todo("t-ffffffffff", { starter: "name", state: "done", doneAt: 2, by: "chat" }),
        todo("t-gggggggggg", { title: "Buy milk", name: "Buy oat milk", state: "done", doneAt: 2, by: "hand" }),
      ]);
      world.desk.todosEdited(before, after);
      await world.settle();
      expect((await world.entries()).map((entry) => [entry.kind, entry.ref, entry.p])).toEqual([
        ["task.completed", { todo: "t-aaaaaaaaaa" }, { title: "Call Dana" }],
        ["task.created", { todo: "t-eeeeeeeeee" }, { title: "Book the dentist" }],
        ["task.completed", { todo: "t-ffffffffff" }, undefined],
        ["task.completed", { todo: "t-gggggggggg" }, { title: "Buy oat milk" }],
      ]);
    });
  });
});

describe("routines", () => {
  it("write what ran and how it ended, and a skip only for a reason the person is told", async () => {
    await inWorld(async (world) => {
      world.desk.routineFired("routine-1", "Morning news", "done");
      world.desk.routineFired("routine-1", undefined, "failed");
      world.desk.routineSkipped("routine-1", "Morning news", "inactive");
      world.desk.routineSkipped("routine-1", undefined, "too_late");
      world.desk.routineSkipped("routine-1", "Morning news", "paused");
      world.desk.routineSkipped("routine-1", "Morning news", "intent_refused", "cancelled");
      world.desk.routineSkipped("routine-1", "Morning news", "intent_refused", "expired");
      world.desk.routineSkipped("routine-1", "Morning news", "no_model");
      await world.settle();
      expect((await world.entries()).map(({ kind, p, ref }) => ({ kind, p, ref }))).toEqual([
        { kind: "routine.fired", p: { title: "Morning news", outcome: "Done" }, ref: { routine: "routine-1" } },
        { kind: "routine.fired", p: { outcome: "Couldn't finish" }, ref: { routine: "routine-1" } },
        { kind: "routine.skipped", p: { title: "Morning news", reason: "none of your devices was used for three days" }, ref: { routine: "routine-1" } },
        { kind: "routine.skipped", p: { reason: "it was too late to start" }, ref: { routine: "routine-1" } },
        { kind: "routine.skipped", p: { title: "Morning news", reason: "its permission ran out" }, ref: { routine: "routine-1" } },
      ]);
    });
  });
});

describe("the first backfill", () => {
  it("writes the runs that began before the journal existed at their own times, once, and none that began after", async () => {
    await inWorld(async (world) => {
      const before = NOW - 10 * 86_400_000;
      // Runs the journal never heard of: two that ended, one still going.
      await world.store.runs.put({ runId: "old-1", kind: "working", status: "done", startedAt: before, endedAt: before + 60_000, title: "Old task" });
      await world.store.runs.put({
        runId: "old-2",
        kind: "working",
        status: "failed",
        startedAt: before + 1000,
        endedAt: before + 90_000,
        title: "Old failure",
      });
      await world.store.runs.put({ runId: "old-3", kind: "working", status: "running", startedAt: before + 2000, title: "Still going" });
      world.clock.now = NOW + 1000;
      // A run that began after the desk first ran writes its own entries and is not backfilled.
      await world.store.runs.put({ runId: "new-1", kind: "working", status: "done", startedAt: NOW + 500, endedAt: NOW + 900, title: "New task" });
      world.desk.keysCame();
      await world.settle();
      const all = [...(await world.entries(localDay(before, undefined))), ...(await world.entries(localDay(before + 90_000, undefined)))];
      const entries = all.filter((entry, index) => all.findIndex((other) => other.id === entry.id) === index);
      expect(entries.map(({ kind, p, at }) => ({ kind, title: p?.title, at }))).toEqual([
        { kind: "task.started", title: "Old task", at: before },
        { kind: "task.started", title: "Old failure", at: before + 1000 },
        { kind: "task.started", title: "Still going", at: before + 2000 },
        { kind: "task.finished", title: "Old task", at: before + 60_000 },
        { kind: "task.failed", title: "Old failure", at: before + 90_000 },
      ]);
      expect(world.logs).toContainEqual(["journal.backfilled", { count: 5 }]);
      world.desk.keysCame();
      await world.settle();
      expect(world.logs.filter(([event]) => event === "journal.backfilled")).toHaveLength(1);
    });
  });

  it("never writes the first entries twice when the object was evicted halfway", async () => {
    await inWorld(async (world) => {
      const before = NOW - 10 * 86_400_000;
      for (const [index, runId] of ["a", "b", "c"].entries()) {
        await world.store.runs.put({ runId, kind: "working", status: "running", startedAt: before + index, title: `Run ${runId}` });
      }
      world.clock.now = NOW + 1000;
      const real = world.store.journal.append.bind(world.store.journal);
      let appended = 0;
      world.store.journal.append = async (entry) => {
        appended += 1;
        if (appended === 2) {
          throw new Error("evicted");
        }
        return real(entry);
      };
      world.desk.keysCame();
      await world.settle();
      world.desk.keysCame();
      await world.settle();
      const titles = (await world.entries(localDay(before, undefined))).map((entry) => entry.p?.title);
      // The rest is lost with the object, and what was written is not written again at the next keys.
      expect(titles).toEqual(["Run a"]);
    });
  });

  it("waits for keys that can read the runs, and is done once", async () => {
    await inWorld(async (world) => {
      await world.store.runs.put({ runId: "old-1", kind: "working", status: "running", startedAt: NOW - 86_400_000, title: "Old task" });
      world.clock.now = NOW + 1000;
      world.clock.ready = false;
      world.desk.keysCame();
      await world.settle();
      expect(world.logs.filter(([event]) => event === "journal.backfilled")).toEqual([]);
      world.clock.ready = true;
      world.desk.keysCame();
      await world.settle();
      expect(world.logs).toContainEqual(["journal.backfilled", { count: 1 }]);
    });
  });
});

describe("retention", () => {
  it("forgets the runs that ended 400 days ago with the brief and steps they kept, and keeps the rest", async () => {
    await inWorld(async (world) => {
      const long = NOW - 450 * 86_400_000;
      const kept = {
        kind: "working" as const,
        status: "done" as const,
        brief: "The brief",
        steps: [{ stepId: "s1", state: "done" as const, label: "A step", at: long }],
      };
      await world.store.runs.put({ ...kept, runId: "long-ago", startedAt: long, endedAt: long + 1000, title: "Long ago" });
      await world.store.runs.put({ ...kept, runId: "recent", startedAt: NOW - 86_400_000, endedAt: NOW - 86_000_000, title: "Recent" });
      await world.store.runs.put({ runId: "going", kind: "working", status: "running", startedAt: long, title: "Going" });
      world.desk.keysCame();
      await world.settle();
      expect(await world.store.runs.get("long-ago")).toBeUndefined();
      expect(await world.store.runs.get("recent")).toMatchObject({ brief: "The brief" });
      expect(await world.store.runs.get("going")).toBeDefined();
    });
  });

  it("drops what is past 400 days once a local day, and tells the outbox", async () => {
    await inWorld(async (world) => {
      await world.store.journal.append({
        at: NOW - 500 * 86_400_000,
        day: localDay(NOW - 500 * 86_400_000, undefined),
        kind: "task.started",
        p: { title: "Ancient" },
      });
      world.desk.keysCame();
      await world.settle();
      expect(world.logs).toContainEqual(["journal.pruned", { count: 1 }]);
      expect(await world.store.journal.isEmpty()).toBe(true);
      expect(world.clock.changed).toBeGreaterThan(0);
      // The same day again prunes nothing more, and asks the store for nothing.
      let asked = 0;
      const real = world.store.journal.prune.bind(world.store.journal);
      world.store.journal.prune = async (now) => {
        asked += 1;
        return real(now);
      };
      world.desk.keysCame();
      world.desk.write({ kind: "task.started", p: { title: "Today" } });
      await world.settle();
      expect(asked).toBe(0);
      world.clock.now += 86_400_000;
      world.desk.write({ kind: "task.started", p: { title: "Tomorrow" } });
      await world.settle();
      expect(asked).toBe(1);
    });
  });
});

describe("what is logged", () => {
  it("is counts and codes: never a kind, a title, a param, a day or an id", async () => {
    await inWorld(async (world) => {
      const canary = "CANARY-9f3a";
      world.clock.zone = "Asia/Tokyo";
      world.desk.runStarted({ runId: `run-${canary}`, title: `Task ${canary}`, thread: "side-1" });
      world.desk.runEnded(`run-${canary}`, "failed", `I got stuck ${canary}`);
      world.desk.noted("memory.added", [{ id: 1, about: [{ name: `Subject ${canary}`, kind: "person" }], topic: `Topic ${canary}` }]);
      world.desk.cardSettled(
        { cardId: `card-${canary}`, thread: undefined },
        { state: "approved", outcome: "done" },
        {
          ...sendAction,
          members: { to: [`${canary}@example.com`], subject: `Subject ${canary}`, text: canary },
        },
      );
      world.desk.connection("connector.connected", `Provider ${canary}`, "act");
      world.desk.routineFired(`routine-${canary}`, `Routine ${canary}`, "done");
      world.desk.routineSkipped(`routine-${canary}`, `Routine ${canary}`, "inactive");
      await world.settle();
      world.desk.keysCame();
      await world.settle();
      const logged = JSON.stringify(world.logs);
      expect(world.logs.length).toBeGreaterThan(5);
      expect(logged).not.toContain(canary);
      expect(logged).not.toMatch(/task\.|memory\.|routine\.|approval\.|connector\.[a-z]|2026-|Tokyo/);
      for (const [event, fields] of world.logs) {
        expect(event).toMatch(/^journal\./);
        expect(Object.keys(fields).every((key) => ["count", "code", "waiting"].includes(key))).toBe(true);
      }
      expect(JSON.stringify(world.failures)).not.toContain(canary);
    });
  });
});
