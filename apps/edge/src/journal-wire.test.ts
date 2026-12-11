// The journal's three reads, answered in rule 324's order on the connection that asked: no keys, busy, unknown, unavailable, else the page or
// the run's detail, each within the limits a frame has.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Run } from "@sylo/loop/store";
import { MAX_FRAME_BYTES, runDetailFrameSchema, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { JournalWire, runDetailOf } from "./journal-wire.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const TODAY = "2026-10-16";
const SOCKET = {} as WebSocket;

interface World {
  readonly wire: JournalWire;
  readonly store: PlainStore;
  /** What was sent, and the asks for keys, in the order they happened. */
  readonly sent: (ServerFrame | "rekey")[];
  readonly failures: unknown[];
  readonly state: { ready: boolean; allowance: Allowance };
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`journal-wire-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const sent: (ServerFrame | "rekey")[] = [];
    const failures: unknown[] = [];
    const held = { ready: true, allowance: new Allowance(100) };
    const wire = new JournalWire({
      journal: store.journal,
      activity: store.activity,
      clientLog: store.clientLog,
      runs: store.runs,
      dayOf: async () => TODAY,
      now: () => NOW,
      ready: () => held.ready,
      get ops() {
        return held.allowance;
      },
      sendTo: (_socket, frame) => void sent.push(frame),
      rekey: () => void sent.push("rekey"),
      failed: (error) => void failures.push(error),
      log: () => undefined,
    });
    await use({ wire, store, sent, failures, state: held });
  });
}

function day(offset: number): string {
  return new Date(Date.UTC(2026, 9, 16 - offset)).toISOString().slice(0, 10);
}

async function entry(store: PlainStore, offset: number, title: string, kind: "task.started" | "memory.recalled" = "task.started"): Promise<void> {
  await store.journal.append({ at: Date.UTC(2026, 9, 16 - offset, 9), day: day(offset), kind, p: { title } });
}

function page(world: World): Extract<ServerFrame, { type: "journal_page" }> {
  const frame = world.sent.at(-1);
  if (frame === undefined || frame === "rekey" || frame.type !== "journal_page") {
    throw new Error(`not a page: ${JSON.stringify(frame)}`);
  }
  return frame;
}

describe("the order of the answers", () => {
  it("asks for keys after it says there are none, reads nothing, and counts no op", async () => {
    await inWorld(async (world) => {
      world.state.ready = false;
      await world.wire.list(SOCKET, { type: "journal_list", opId: "a" });
      await world.wire.day(SOCKET, { type: "journal_day", opId: "b", day: TODAY });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "c", runId: "run-1" });
      expect(world.sent).toEqual([
        { type: "journal_result", opId: "a", code: "no_keys" },
        "rekey",
        { type: "journal_result", opId: "b", code: "no_keys" },
        "rekey",
        { type: "journal_result", opId: "c", code: "no_keys" },
        "rekey",
      ]);
      expect(world.state.allowance.take(NOW)).toBe(true);
    });
  });

  it("answers busy past the minute's ops, shared with the notes' and the pages', before it looks for the day or run", async () => {
    await inWorld(async (world) => {
      world.state.allowance = new Allowance(1);
      await world.wire.list(SOCKET, { type: "journal_list", opId: "a" });
      await world.wire.day(SOCKET, { type: "journal_day", opId: "b", day: TODAY });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "c", runId: "run-1" });
      expect(world.sent).toEqual([
        { type: "journal_page", opId: "a", days: [], more: false },
        { type: "journal_result", opId: "b", code: "busy" },
        { type: "journal_result", opId: "c", code: "busy" },
      ]);
    });
  });

  it("answers unknown for a day or a run that isn't there, and unavailable, reporting it, for what can't be read", async () => {
    await inWorld(async (world) => {
      await world.wire.day(SOCKET, { type: "journal_day", opId: "a", day: "2026-01-01" });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "b", runId: "nope" });
      expect(world.sent).toEqual([
        { type: "journal_result", opId: "a", code: "unknown" },
        { type: "journal_result", opId: "b", code: "unknown" },
      ]);
      world.sent.length = 0;
      world.store.journal.entries = async () => {
        throw new Error("storage unavailable");
      };
      await entry(world.store, 0, "Today");
      await world.wire.day(SOCKET, { type: "journal_day", opId: "c", day: TODAY });
      expect(world.sent).toEqual([{ type: "journal_result", opId: "c", code: "unavailable" }]);
      expect(world.failures).toHaveLength(1);
    });
  });

  it("answers no_keys, and asks for them, when the keys went between the check and the read", async () => {
    await inWorld(async (world) => {
      world.store.journal.counts = async () => {
        throw new SealedStoreLocked();
      };
      await world.wire.day(SOCKET, { type: "journal_day", opId: "a", day: TODAY });
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "no_keys" }, "rekey"]);
      expect(world.failures).toEqual([]);
    });
  });
});

describe("journal_list", () => {
  it("answers an empty journal with no days", async () => {
    await inWorld(async (world) => {
      await world.wire.list(SOCKET, { type: "journal_list", opId: "a" });
      expect(world.sent).toEqual([{ type: "journal_page", opId: "a", days: [], more: false }]);
    });
  });

  it("gives seven days a page, newest first, today's entries on a first page only, and each day's summary with the time it was made", async () => {
    await inWorld(async (world) => {
      for (let offset = 0; offset < 9; offset++) {
        await entry(world.store, offset, `Day ${offset} first`);
        await entry(world.store, offset, `Day ${offset} second`);
      }
      await entry(world.store, 0, "Looked something up", "memory.recalled");
      await world.store.journal.setSummary({ day: day(2), summary: "I did two things.", at: NOW - 1000, through: 6 });
      await world.wire.list(SOCKET, { type: "journal_list", opId: "a" });
      const first = page(world);
      expect(first.more).toBe(true);
      expect(first.days.map((each) => each.day)).toEqual([0, 1, 2, 3, 4, 5, 6].map(day));
      expect(first.days[0]).toMatchObject({ day: TODAY, count: 3, notable: 2 });
      expect(first.days[0]?.entries?.map((each) => each.id)).toEqual(["j19", "j2", "j1"]);
      expect(first.days.slice(1).every((each) => each.entries === undefined)).toBe(true);
      expect(first.days[2]).toMatchObject({ summary: "I did two things.", summaryAt: NOW - 1000 });
      expect(first.days[1]).not.toHaveProperty("summary");
      await world.wire.list(SOCKET, { type: "journal_list", opId: "b", before: day(6) });
      const second = page(world);
      expect(second.days.map((each) => each.day)).toEqual([day(7), day(8)]);
      expect(second.more).toBe(false);
      expect(second.days.every((each) => each.entries === undefined)).toBe(true);
      // A continuation from today's day never carries entries, and a first page when today holds none starts at the newest day with one.
      await world.wire.list(SOCKET, { type: "journal_list", opId: "c", before: TODAY });
      expect(page(world).days[0]).toMatchObject({ day: day(1) });
      expect(page(world).days[0]?.entries).toBeUndefined();
    });
  });

  it("does not put entries on a first page whose newest day isn't today", async () => {
    await inWorld(async (world) => {
      await entry(world.store, 3, "Three days ago");
      await world.wire.list(SOCKET, { type: "journal_list", opId: "a" });
      expect(page(world).days).toEqual([{ day: day(3), count: 1, notable: 1 }]);
    });
  });
});

describe("journal_day", () => {
  it("gives a day's newest entries within a page's limits and carries on below the last it gave", async () => {
    await inWorld(async (world) => {
      for (let each = 1; each <= 130; each++) {
        await entry(world.store, 0, `Entry ${each}`);
      }
      await world.wire.day(SOCKET, { type: "journal_day", opId: "a", day: TODAY });
      const first = page(world);
      expect(first.more).toBe(true);
      expect(first.days).toHaveLength(1);
      expect(first.days[0]).toMatchObject({ day: TODAY, count: 130 });
      expect(first.days[0]?.entries).toHaveLength(100);
      expect(first.days[0]?.entries?.[0]?.id).toBe("j130");
      await world.wire.day(SOCKET, { type: "journal_day", opId: "b", day: TODAY, before: 31 });
      const last = page(world);
      expect(last.days[0]?.entries?.map((each) => each.id)).toEqual(Array.from({ length: 30 }, (_, index) => `j${30 - index}`));
      expect(last.more).toBe(false);
    });
  });

  it("gives fewer entries when their words would pass a page's 16,000 characters, so a frame always fits", async () => {
    await inWorld(async (world) => {
      const wordy = "w".repeat(120);
      for (let each = 0; each < 60; each++) {
        await world.store.journal.append({
          at: NOW + each,
          day: TODAY,
          kind: "approval.given",
          p: { act: wordy, outcome: wordy, reason: wordy, what: wordy },
        });
      }
      await world.wire.day(SOCKET, { type: "journal_day", opId: "a", day: TODAY });
      const answer = page(world);
      const held = answer.days[0]?.entries ?? [];
      expect(held.length).toBeGreaterThan(0);
      expect(held.length).toBeLessThan(60);
      expect(held.length * 480).toBeLessThanOrEqual(16_480);
      expect(answer.more).toBe(true);
      expect(JSON.stringify(answer).length).toBeLessThan(MAX_FRAME_BYTES);
    });
  });

  it("does not send a page a stored summary would break", async () => {
    await inWorld(async (world) => {
      await entry(world.store, 0, "Today");
      await world.store.journal.setSummary({ day: TODAY, summary: "x".repeat(300), at: NOW, through: 1 });
      await world.wire.day(SOCKET, { type: "journal_day", opId: "a", day: TODAY });
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "unavailable" }]);
      expect(world.failures).toHaveLength(1);
    });
  });
});

describe("run_detail_get", () => {
  const steps = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ stepId: `s${index + 1}`, state: "done" as const, label: `Step ${index + 1}`, at: NOW + index }));

  it("gives what an ended run kept: its brief, its steps oldest first, how it ended and when", async () => {
    await inWorld(async (world) => {
      const run: Run = {
        runId: "run-1",
        kind: "working",
        status: "failed",
        startedAt: NOW - 60_000,
        endedAt: NOW - 1000,
        title: "Finding flights",
        brief: "Direct flights, mornings.",
        steps: steps(3),
      };
      await world.store.runs.put(run);
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      expect(world.sent).toEqual([
        {
          type: "run_detail",
          opId: "a",
          runId: "run-1",
          title: "Finding flights",
          brief: "Direct flights, mornings.",
          steps: steps(3),
          outcome: "failed",
          endedAt: NOW - 1000,
          startedAt: NOW - 60_000,
        },
      ]);
    });
  });

  it("gives the whole words of a step that is words that reached the run, beside its cut label (client protocol, rules 790 and 849)", async () => {
    await inWorld(async (world) => {
      const words = "No overnight flights, and a window seat if there is one, and nothing that lands after eleven at night either";
      await world.store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: NOW - 60_000,
        endedAt: NOW - 1000,
        title: "Finding flights",
        steps: [
          {
            stepId: "m1",
            state: "done",
            label: "No overnight flights, and a window seat if there is one, and nothing that lands…",
            at: NOW,
            kind: "told",
            words,
          },
        ],
      });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      const [answer] = world.sent;
      expect(answer !== "rekey" && answer?.type === "run_detail" ? answer.steps[0] : undefined).toMatchObject({ kind: "told", words });
    });
  });

  it("gives what a step was given and what came back, on the step the run took (client protocol, rule 849)", async () => {
    await inWorld(async (world) => {
      const step = {
        stepId: "s1",
        state: "done",
        label: "I’m searching the web",
        at: NOW,
        kind: "search",
        call: 'sylo web search --query "flights"',
        result: "Kayak: OAK to LIS",
      } as const;
      await world.store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: NOW - 60_000,
        endedAt: NOW - 1000,
        title: "Finding flights",
        steps: [step],
      });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      const [answer] = world.sent;
      expect(answer !== "rekey" && answer?.type === "run_detail" ? answer.steps[0] : undefined).toEqual(step);
    });
  });

  it("gives the messages a task wrote whole, and a page of them holds no more text than a frame takes, the older ones left to the next page (client protocol, rule 849)", async () => {
    await inWorld(async (world) => {
      const long = (n: number): string => `Report ${n}.\n\n${"A line of what it found. ".repeat(150).trim()}`;
      const reports = Array.from({ length: 30 }, (_, n) => ({
        stepId: `w${n + 1}`,
        state: "done" as const,
        label: `Report ${n + 1}.`,
        at: NOW - 30_000 + n * 1000,
        kind: "wrote" as const,
        words: long(n + 1),
      }));
      await world.store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: NOW - 60_000,
        endedAt: NOW - 1000,
        title: "Finding flights",
        steps: reports,
      });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      const [answer] = world.sent;
      if (answer === "rekey" || answer?.type !== "run_detail") {
        throw new Error("not a detail");
      }
      expect(answer.steps.at(-1)).toMatchObject({ stepId: "w30", kind: "wrote", words: long(30) });
      expect(answer.steps.length).toBeLessThan(30);
      expect(answer.steps.length).toBeGreaterThan(10);
      expect(answer.earlier).toBe(true);
      expect(new TextEncoder().encode(JSON.stringify(answer)).length).toBeLessThan(131_072);
    });
  });

  it("counts a page's text as the JSON the frame holds, so messages heavy with quotes and line breaks still fit a frame", async () => {
    await inWorld(async (world) => {
      // 4000 characters that take 8000 bytes once escaped: 20 of them are under 90000 raw bytes but about 160 KB in the frame
      const heavy = `${'"\n'.repeat(1999)}""`;
      const reports = Array.from({ length: 30 }, (_, n) => ({
        stepId: `w${n + 1}`,
        state: "done" as const,
        label: `Report ${n + 1}.`,
        at: NOW - 30_000 + n * 1000,
        kind: "wrote" as const,
        words: heavy,
      }));
      await world.store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: NOW - 60_000,
        endedAt: NOW - 1000,
        title: "Finding flights",
        steps: reports,
      });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      const [answer] = world.sent;
      if (answer === "rekey" || answer?.type !== "run_detail") {
        throw new Error("not a detail");
      }
      expect(answer.steps.at(-1)).toMatchObject({ stepId: "w30", words: heavy });
      expect(answer.steps.length).toBeGreaterThan(5);
      expect(answer.steps.length).toBeLessThan(15);
      expect(answer.earlier).toBe(true);
      expect(new TextEncoder().encode(JSON.stringify(answer)).length).toBeLessThan(131_072);
    });
  });

  it("gives a helper's chat, summary, Sparks, helpers and the kind and site of each step, beside the rest", async () => {
    await inWorld(async (world) => {
      await world.store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: NOW - 60_000,
        endedAt: NOW - 1000,
        title: "Finding flights",
        thread: "side-1",
        summary: "Two direct flights.",
        sparks: 4200,
        parentRunId: "run-0",
        helpers: ["run-2"],
        steps: [{ stepId: "s1", state: "done", label: "Reading example.com", at: NOW, kind: "read", site: "example.com", detail: "example.com/news" }],
      });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      expect(world.sent).toEqual([
        {
          type: "run_detail",
          opId: "a",
          runId: "run-1",
          title: "Finding flights",
          thread: "side-1",
          parent: "run-0",
          helpers: ["run-2"],
          summary: "Two direct flights.",
          sparks: 4200,
          steps: [{ stepId: "s1", state: "done", label: "Reading example.com", at: NOW, kind: "read", site: "example.com", detail: "example.com/news" }],
          outcome: "done",
          endedAt: NOW - 1000,
          startedAt: NOW - 60_000,
        },
      ]);
    });
  });

  it("gives an ended task what it took, and a task still going nothing of it (client protocol, rule 322, capability task_record)", async () => {
    await inWorld(async (world) => {
      const record = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 };
      await world.store.runs.put({ runId: "run-1", kind: "working", status: "done", startedAt: NOW - 720_000, endedAt: NOW, title: "Invite", record });
      await world.store.runs.put({ runId: "run-2", kind: "working", status: "running", startedAt: NOW - 5000, title: "Going", record });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "b", runId: "run-2" });
      expect(world.sent[0]).toMatchObject({ type: "run_detail", runId: "run-1", record });
      expect(world.sent[1]).not.toHaveProperty("record");
    });
  });

  it("tells one number for what an ended task cost: its record's, whatever an older stored run also holds (guard: one source)", async () => {
    await inWorld(async (world) => {
      const record = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 };
      await world.store.runs.put({
        runId: "run-1",
        kind: "working",
        status: "done",
        startedAt: NOW - 720_000,
        endedAt: NOW,
        title: "Old",
        sparks: 4200,
        record,
      });
      await world.store.runs.put({ runId: "run-2", kind: "working", status: "done", startedAt: NOW - 720_000, endedAt: NOW, title: "Plain", sparks: 4200 });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "b", runId: "run-2" });
      const [first, second] = world.sent;
      expect(first !== "rekey" && first?.type === "run_detail" ? [first.sparks, first.record?.sparks] : []).toEqual([38_000_000, 38_000_000]);
      expect(second !== "rekey" && second?.type === "run_detail" ? second.sparks : undefined).toBe(4200);
    });
  });

  it("gives a run still going no outcome, one with no steps an empty list, and a page of the latest steps the record keeps, at most 50", async () => {
    await inWorld(async (world) => {
      await world.store.runs.put({ runId: "run-1", kind: "working", status: "running", startedAt: NOW - 5000, title: "Going" });
      await world.store.runs.put({ runId: "run-2", kind: "working", status: "done", startedAt: NOW - 5000, endedAt: NOW, title: "Long", steps: steps(60) });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "a", runId: "run-1" });
      await world.wire.runDetail(SOCKET, { type: "run_detail_get", opId: "b", runId: "run-2" });
      expect(world.sent[0]).toEqual({ type: "run_detail", opId: "a", runId: "run-1", title: "Going", steps: [], startedAt: NOW - 5000 });
      const long = world.sent[1];
      expect(long !== "rekey" && long?.type === "run_detail" ? long.steps.map((step) => step.stepId) : []).toEqual(
        Array.from({ length: 50 }, (_, index) => `s${index + 11}`),
      );
      expect(long !== "rekey" && long?.type === "run_detail" ? long.earlier : undefined).toBe(true);
      // However many a record holds, a frame carries at most the latest 50, and says there are older.
      const held: Run = { runId: "run-3", kind: "working", status: "done", startedAt: 1, endedAt: 2, title: "Longer", steps: steps(70) };
      const latest = runDetailOf({ type: "run_detail_get", opId: "c", runId: "run-3" }, held);
      expect(latest.steps.map((step) => step.stepId)).toEqual(Array.from({ length: 50 }, (_, index) => `s${index + 21}`));
      expect(latest.earlier).toBe(true);
    });
  });

  it("says how many files an ended task kept and their bytes, and nothing for one still going or one that kept none", () => {
    const ask = { type: "run_detail_get", opId: "k", runId: "run-3" } as const;
    const done: Run = { runId: "run-3", kind: "working", status: "done", startedAt: 1, endedAt: 2, title: "Kept" };
    expect(runDetailOf(ask, done, { files: 3, bytes: 12_000_000 }).kept).toEqual({ files: 3, bytes: 12_000_000 });
    expect(runDetailOf(ask, done)).not.toHaveProperty("kept");
    expect(runDetailOf(ask, done, { files: 0, bytes: 0 })).not.toHaveProperty("kept");
    expect(runDetailOf(ask, { ...done, status: "running" }, { files: 1, bytes: 5 })).not.toHaveProperty("kept");
  });

  it("pages back through a long record from the step it is given to its first, and says when no older step remains", () => {
    const held: Run = { runId: "run-3", kind: "working", status: "done", startedAt: 1, endedAt: 2, title: "Longer", steps: steps(130) };
    const ask = (before?: string) => runDetailOf({ type: "run_detail_get", opId: "c", runId: "run-3", ...(before === undefined ? {} : { before }) }, held);
    const second = ask("s81");
    expect(second.steps.map((step) => step.stepId)).toEqual(Array.from({ length: 50 }, (_, index) => `s${index + 31}`));
    expect(second.earlier).toBe(true);
    const last = ask("s31");
    expect(last.steps.map((step) => step.stepId)).toEqual(Array.from({ length: 30 }, (_, index) => `s${index + 1}`));
    expect(last).not.toHaveProperty("earlier");
    // a step the record does not hold names nothing older
    expect(ask("s999").steps).toEqual([]);
    expect(ask("s999")).not.toHaveProperty("earlier");
    expect(runDetailFrameSchema.safeParse(second).success).toBe(true);
  });
});

describe("run_detail_get of a browser task (client protocol, rules 322 and 638)", () => {
  const ask = { type: "run_detail_get", opId: "e", runId: "run-9" } as const;
  const browsed = (extra: Partial<Run>): Run => ({
    runId: "run-9",
    kind: "working",
    status: "done",
    startedAt: 1000,
    endedAt: 9000,
    title: "Reading Hacker News front page",
    browsed: true,
    ...extra,
  });

  it("keeps a run's summary whole past 160 and leaves one over the protocol's bound out, never cut (rule 634)", () => {
    const long = `${"I put together a plan for the lease renewal. ".repeat(20)}`.trim();
    expect(long.length).toBeGreaterThan(160);
    expect(runDetailOf(ask, browsed({ summary: long })).summary).toBe(long);
    expect(runDetailOf(ask, browsed({ summary: "s".repeat(1001) }))).not.toHaveProperty("summary");
    expect(runDetailOf(ask, browsed({}))).not.toHaveProperty("summary");
  });

  it("sends a done task's account (rule 874) with its detail, and leaves one that is not well formed out, never sent to be refused", () => {
    const account = "The 09:45 stops in Madrid, and the fare holds until Friday.";
    const sent = runDetailOf(ask, browsed({ summary: "The 07:10 is direct.", debrief: account }));
    expect(sent).toMatchObject({ summary: "The 07:10 is direct.", debrief: account });
    expect(runDetailFrameSchema.safeParse(sent).success).toBe(true);
    for (const bad of ["two\nlines", "x".repeat(401), " padded "]) {
      const left = runDetailOf(ask, browsed({ debrief: bad }));
      expect(left, JSON.stringify(bad)).not.toHaveProperty("debrief");
      expect(runDetailFrameSchema.safeParse(left).success).toBe(true);
    }
    // a run that has not ended says no account yet
    expect(runDetailOf(ask, browsed({ status: "running", debrief: account }))).not.toHaveProperty("debrief");
    expect(runDetailOf(ask, browsed({}))).not.toHaveProperty("debrief");
  });

  it("says each site its page reached as a step, first, so a task far down Done has them without the list of browser tasks", () => {
    const detail = runDetailOf(ask, browsed({ sites: ["news.ycombinator.com", "example.org"] }));
    expect(detail.steps.map((step) => [step.label, step.site, step.state])).toEqual([
      ["Opened news.ycombinator.com", "news.ycombinator.com", "done"],
      ["Opened example.org", "example.org", "done"],
    ]);
    expect(detail.steps.map((step) => step.at)).toEqual([1000, 1001]);
  });

  it("dates the sites of a task that waited for the browser from when it got one, after the step that said it waited", () => {
    const waited = { stepId: "m1", state: "done" as const, label: "Waiting for the browser", at: 1000 };
    const detail = runDetailOf(ask, browsed({ sites: ["news.ycombinator.com"], steps: [waited], browserAt: 5000 }));
    expect(detail.steps.map((step) => [step.label, step.at])).toEqual([
      ["Waiting for the browser", 1000],
      ["Opened news.ycombinator.com", 5000],
    ]);
  });

  it("keeps the steps the run wrote in their place, says no site twice, and adds none to a task that did not browse", () => {
    const wrote = { stepId: "a1", state: "done" as const, label: "On example.org", at: 5000, site: "example.org" };
    const detail = runDetailOf(ask, browsed({ sites: ["news.ycombinator.com", "example.org"], steps: [wrote] }));
    expect(detail.steps.map((step) => step.label)).toEqual(["Opened news.ycombinator.com", "On example.org"]);
    expect(runDetailOf(ask, browsed({ browsed: undefined as never, sites: ["example.org"] })).steps).toEqual([]);
    expect(runDetailOf(ask, browsed({})).steps).toEqual([]);
  });

  it("reads a site the task wrote a step for as that step, at the time its page got there, and works out the sites it has none for", () => {
    const opened = { stepId: "m2", state: "done" as const, label: "Opened news.ycombinator.com", at: 4200, site: "news.ycombinator.com" };
    const detail = runDetailOf(ask, browsed({ sites: ["news.ycombinator.com", "example.org"], steps: [opened] }));
    expect(detail.steps.map((step) => [step.stepId, step.label, step.at])).toEqual([
      ["visit-2", "Opened example.org", 1001],
      ["m2", "Opened news.ycombinator.com", 4200],
    ]);
  });

  it("says a site only when no step of the task names it, and places it among the steps by its time", () => {
    const wrote = Array.from({ length: 50 }, (_, index) => ({
      stepId: index >= 48 ? `m${index - 47}` : `s${index}`,
      state: "done" as const,
      label: index >= 48 ? `Opened site${index - 48}.example.org` : `Step ${index}`,
      at: 2000 + index,
      ...(index >= 48 ? { site: `site${index - 48}.example.org` } : {}),
    }));
    const full = runDetailOf(ask, browsed({ sites: ["site0.example.org", "site1.example.org"], steps: wrote }));
    expect(full.steps).toHaveLength(50);
    expect(full.steps.map((step) => step.label)).toEqual(wrote.map((step) => step.label));
    expect(full).not.toHaveProperty("earlier");
    // a site with no step of its own is one more step, before the others by its time: the page of the newest 50 leaves it to the older page
    const bare = runDetailOf(ask, browsed({ sites: ["site0.example.org", "other.example.org"], steps: wrote }));
    expect(bare.steps).toHaveLength(50);
    expect(bare.earlier).toBe(true);
    expect(bare.steps.some((step) => step.label === "Opened other.example.org")).toBe(false);
    const older = runDetailOf({ ...ask, before: bare.steps[0]?.stepId ?? "" }, browsed({ sites: ["site0.example.org", "other.example.org"], steps: wrote }));
    expect(older.steps.map((step) => step.label)).toEqual(["Opened other.example.org"]);
  });

  it("keeps a frame the protocol accepts for a site name as long as a host may be, and the sites in view when the run wrote a full 50 steps", () => {
    const long = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.example.org`;
    const detail = runDetailOf(ask, browsed({ sites: [long] }));
    expect(runDetailFrameSchema.safeParse(detail).success).toBe(true);
    const wrote = Array.from({ length: 50 }, (_, index) => ({ stepId: `s${index}`, state: "done" as const, label: `Step ${index}`, at: 2000 + index }));
    const full = runDetailOf(ask, browsed({ sites: ["news.ycombinator.com", "example.org"], steps: wrote }));
    expect(full.steps).toHaveLength(50);
    expect(full.steps[0]?.label).toBe("Step 0");
    expect(full.steps.at(-1)?.label).toBe("Step 49");
    expect(full.earlier).toBe(true);
    const older = runDetailOf({ ...ask, before: "s0" }, browsed({ sites: ["news.ycombinator.com", "example.org"], steps: wrote }));
    expect(older.steps.map((step) => step.label)).toEqual(["Opened news.ycombinator.com", "Opened example.org"]);
    expect(older.earlier).toBeUndefined();
    expect(runDetailFrameSchema.safeParse(full).success).toBe(true);
  });
});

describe("browser_tasks_get", () => {
  const ask = { type: "browser_tasks_get", opId: "a" } as const;
  const browsed = (runId: string, endedAt: number, extra: Partial<Run> = {}): Run => ({
    runId,
    kind: "working",
    status: "done",
    startedAt: endedAt - 500,
    endedAt,
    title: `Task ${runId}`,
    browsed: true,
    ...extra,
  });

  it("answers the browser tasks that ended, newest first, each with how it ended and the sites its page reached, and none of the other runs", async () => {
    await inWorld(async (world) => {
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "browser_tasks", opId: "a", tasks: [] }]);
      world.sent.length = 0;
      await world.store.runs.put(browsed("run-1", 5000, { sites: ["lume.example.com", "menu.example.org"] }));
      await world.store.runs.put(browsed("run-2", 9000, { status: "stopped" }));
      await world.store.runs.put({ ...browsed("run-3", 7000, { status: "failed", sites: ["maps.example.net"] }) });
      await world.store.runs.put({ runId: "run-4", kind: "working", status: "done", startedAt: 100, endedAt: 8000, title: "Flights" });
      await world.store.runs.put({ runId: "run-5", kind: "working", status: "running", startedAt: 200, title: "Going", browser: true });
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([
        {
          type: "browser_tasks",
          opId: "a",
          tasks: [
            { runId: "run-2", title: "Task run-2", startedAt: 8500, endedAt: 9000, outcome: "stopped", sites: [] },
            { runId: "run-3", title: "Task run-3", startedAt: 6500, endedAt: 7000, outcome: "failed", sites: ["maps.example.net"] },
            { runId: "run-1", title: "Task run-1", startedAt: 4500, endedAt: 5000, outcome: "done", sites: ["lume.example.com", "menu.example.org"] },
          ],
        },
      ]);
    });
  });

  it("gives at most 20, the newest", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < 25; index += 1) {
        await world.store.runs.put(browsed(`run-${String(index).padStart(2, "0")}`, 1000 + index));
      }
      await world.wire.browserTasks(SOCKET, ask);
      const frame = world.sent.at(-1);
      if (frame === undefined || frame === "rekey" || frame.type !== "browser_tasks") {
        throw new Error(`not a list: ${JSON.stringify(frame)}`);
      }
      expect(frame.tasks.map((task) => task.runId)).toEqual(Array.from({ length: 20 }, (_, index) => `run-${String(24 - index).padStart(2, "0")}`));
    });
  });

  it("leaves out a task whose record doesn't make one, and sends the others", async () => {
    await inWorld(async (world) => {
      await world.store.runs.put(browsed("run-1", 5000, { title: "x".repeat(500) }));
      await world.store.runs.put(browsed("run-2", 4000));
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "browser_tasks", opId: "a", tasks: [expect.objectContaining({ runId: "run-2" })] }]);
    });
  });

  it("answers no_keys and asks for keys, busy past the minute's ops, and unavailable, reporting it, for what can't be read", async () => {
    await inWorld(async (world) => {
      world.state.ready = false;
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "no_keys" }, "rekey"]);
      world.sent.length = 0;
      world.state.ready = true;
      world.state.allowance = new Allowance(0);
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "busy" }]);
      world.sent.length = 0;
      world.state.allowance = new Allowance(100);
      world.store.runs.browserTasks = async () => {
        throw new SealedStoreLocked();
      };
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "no_keys" }, "rekey"]);
      world.sent.length = 0;
      world.store.runs.browserTasks = async () => {
        throw new Error("storage unavailable");
      };
      await world.wire.browserTasks(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "unavailable" }]);
      expect(world.failures).toHaveLength(1);
    });
  });
});

describe("the person's activity log", () => {
  const event = (n: number) => ({
    at: NOW - 1000 + n,
    actor: "person" as const,
    action: "vault.add" as const,
    kind: "login" as const,
    site: "example.com",
    outcome: "done" as const,
  });

  it("answers a page newest first, then the events below its oldest, and nothing once it has them all", async () => {
    await inWorld(async (world) => {
      for (const n of [1, 2, 3]) {
        await world.store.activity.append(event(n), NOW);
      }
      await world.wire.activity(SOCKET, { type: "activity_list", opId: "a", limit: 2 });
      await world.wire.activity(SOCKET, { type: "activity_list", opId: "b", before: 2, limit: 2 });
      await world.wire.activity(SOCKET, { type: "activity_list", opId: "c", before: 1 });
      expect(world.sent).toEqual([
        {
          type: "activity_page",
          opId: "a",
          events: [
            { seq: 3, event: event(3) },
            { seq: 2, event: event(2) },
          ],
          more: true,
        },
        { type: "activity_page", opId: "b", events: [{ seq: 1, event: event(1) }], more: false },
        { type: "activity_page", opId: "c", events: [], more: false },
      ]);
    });
  });

  it("answers no_keys and asks for keys, busy past the minute's ops, and unavailable, reporting it, for what can't be read", async () => {
    await inWorld(async (world) => {
      const ask = { type: "activity_list", opId: "a" } as const;
      world.state.ready = false;
      await world.wire.activity(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "no_keys" }, "rekey"]);
      world.sent.length = 0;
      world.state.ready = true;
      world.state.allowance = new Allowance(0);
      await world.wire.activity(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "busy" }]);
      world.sent.length = 0;
      world.state.allowance = new Allowance(100);
      world.store.activity.page = async () => {
        throw new SealedStoreLocked();
      };
      await world.wire.activity(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "no_keys" }, "rekey"]);
      world.sent.length = 0;
      world.store.activity.page = async () => {
        throw new Error("storage unavailable");
      };
      await world.wire.activity(SOCKET, ask);
      expect(world.sent).toEqual([{ type: "journal_result", opId: "a", code: "unavailable" }]);
      expect(world.failures).toHaveLength(1);
    });
  });
});

describe("what a task kept for the person, in a run's detail", () => {
  const ask = { type: "run_detail_get", opId: "c", runId: "run-9" } as const;
  const kept = { next: ["Book the 9:40 flight"], notes: ["The fare leaves out a bag"], blockers: ["The site asked for a login"] };

  it("is told for an ended run, whatever its outcome, and for none still going", () => {
    for (const status of ["done", "failed", "stopped"] as const) {
      const ended: Run = { runId: "run-9", kind: "working", status, startedAt: 1, endedAt: 2, title: "Flights", ...kept };
      expect(runDetailOf(ask, ended)).toMatchObject(kept);
    }
    const going: Run = { runId: "run-9", kind: "working", status: "running", startedAt: 1, title: "Flights", ...kept };
    expect(runDetailOf(ask, going)).not.toHaveProperty("next");
    const none: Run = { runId: "run-9", kind: "working", status: "done", startedAt: 1, endedAt: 2, title: "Flights" };
    expect(runDetailOf(ask, none)).not.toHaveProperty("notes");
  });

  it("is only ever what validates: a list a stored record holds that breaks the bounds is left out, never sent to be refused", () => {
    const damaged = {
      runId: "run-9",
      kind: "working",
      status: "done",
      startedAt: 1,
      endedAt: 2,
      title: "Flights",
      next: ["a", "A"],
      notes: [""],
      blockers: ["fine"],
    } as Run;
    const detail = runDetailOf(ask, damaged);
    expect(detail.next).toEqual(["a"]);
    expect(detail).not.toHaveProperty("notes");
    expect(detail.blockers).toEqual(["fine"]);
    expect(runDetailFrameSchema.safeParse(detail).success).toBe(true);
  });
});
