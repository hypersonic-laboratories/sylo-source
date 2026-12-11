import { describe, expect, test } from "vitest";
import { type Read, readOf } from "../sylo/journal/task-read";
import type { RunDetail } from "../sylo/journal/types";
import type { EndedRun, GoingRun, RunBook, WrittenBy } from "../things/runs";
import { type Task, taskFromDetail, taskIn } from "./task";
import { threadOf } from "./thread";

// Every message that reached a run is a bubble in its task's thread, on every path a task comes by: heard live (a running one, an ended one), read from the
// journal, and a live one with its earlier steps read in. One task screen draws all of them (web, iOS and Android alike), so this is the one place to hold it.

const NONE: WrittenBy = new Map();
const NAMES = new Map<string, string>();

/** Browser work all through a run, and `n` messages put among it: before any step, between two, at the very same moment as a step, and after the last. */
const SLOTS = [-1, 3, 3, 11, 12, 29, 40];
function story(n: number) {
  const work = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, label: `Open page ${i}`, at: 2000 + i * 100 }));
  const said = SLOTS.slice(0, n).map((after, j) => ({
    id: `m${j}`,
    // the same words said twice must stay two bubbles
    label: j % 2 === 0 ? "Leave out reuters.com" : `Also ${j}`,
    at: after < 0 ? 1500 : 2000 + Math.min(after, 29) * 100,
    after,
    kind: (j % 3 === 1 ? "told" : "steer") as "steer" | "told",
  }));
  const steps: { id: string; label: string; at: number; kind?: "steer" | "told" }[] = [];
  work.forEach((w, i) => {
    for (const m of said) if (m.after === i - 1 || (i === 0 && m.after < 0)) steps.push({ id: m.id, label: m.label, at: m.at, kind: m.kind });
    steps.push(w);
  });
  for (const m of said) if (m.after >= 29) steps.push({ id: m.id, label: m.label, at: m.at + 500, kind: m.kind });
  return { steps, said };
}

const asRun = (steps: ReturnType<typeof story>["steps"]) =>
  steps.map((s) => ({ stepId: s.id, label: s.label, at: s.at, state: "done" as const, ...(s.kind ? { kind: s.kind } : {}) }));
const going = (steps: ReturnType<typeof asRun>): GoingRun => ({
  runId: "r",
  title: "headlines",
  startedAt: 1000,
  beats: [{ at: 1000, state: "running" }],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  steps,
});
const ended = (steps: ReturnType<typeof asRun>): EndedRun => ({
  runId: "r",
  title: "headlines",
  startedAt: 1000,
  beats: [{ at: 1000, state: "running" }],
  thread: null,
  ending: "done",
  endedAt: 9000,
  stopSent: false,
  steps,
});
const book = (g: GoingRun[], e: EndedRun[] = []): RunBook => ({ going: g, ended: e });
const detailOf = (steps: ReturnType<typeof story>["steps"]): RunDetail => ({
  runId: "r",
  title: "headlines",
  startedAt: 1000,
  outcome: "done",
  endedAt: 9000,
  steps: steps.map((s) => ({ id: s.id, label: s.label, at: s.at, state: "done" as const, ...(s.kind ? { kind: s.kind } : {}) })),
});

const bubbles = (t: Task) => threadOf(t).flatMap((e) => (e.kind === "in" ? [`${e.from}:${e.text}:${e.at}`] : []));

describe.each([1, 2, 3, 5, 7])("a run with %i messages that reached it", (n) => {
  const { steps, said } = story(n);
  const want = said.map((m) => `${m.kind === "steer" ? "you" : "sylo"}:${m.label}:${steps.find((s) => s.id === m.id)?.at}`).sort();

  test("heard live, running: every one is a bubble", () => {
    const t = taskIn(book([going(asRun(steps))]), NONE, "r", NAMES);
    expect(bubbles(t as Task).sort()).toEqual(want);
  });

  test("heard live, ended: every one is a bubble", () => {
    const t = taskIn(book([], [ended(asRun(steps))]), NONE, "r", NAMES);
    expect(bubbles(t as Task).sort()).toEqual(want);
  });

  test("read from the journal: every one is a bubble, and the journal's order does not matter", () => {
    expect(bubbles(taskFromDetail(detailOf(steps))).sort()).toEqual(want);
    expect(bubbles(taskFromDetail(detailOf([...steps].reverse()))).sort()).toEqual(want);
  });

  test("a live task that heard only its newest twenty steps, with the journal's read under it: every one is a bubble, once", () => {
    const heardSteps = asRun(steps.slice(-20));
    const heard = taskIn(book([going(heardSteps)]), NONE, "r", NAMES) as Task;
    const journal: Read<string> = { kind: "ready", task: taskFromDetail(detailOf(steps)) };
    const shown = readOf(heard, journal);
    expect(shown.kind).toBe("ready");
    expect(bubbles((shown as { task: Task }).task).sort()).toEqual(want);
  });

  test("an ended task heard live, with the journal's read: every one is a bubble", () => {
    const heard = taskIn(book([], [ended(asRun(steps.slice(-20)))]), NONE, "r", NAMES) as Task;
    const shown = readOf(heard, { kind: "ready", task: taskFromDetail(detailOf(steps)) });
    expect(bubbles((shown as { task: Task }).task).sort()).toEqual(want);
  });
});

describe("the thread keeps messages in the order the run gave them", () => {
  test("a message stands after the step the task was on, and two sent at one moment keep their order", () => {
    const t = taskFromDetail({
      runId: "r",
      title: "x",
      startedAt: 1,
      outcome: "done",
      steps: [
        { id: "a", state: "done", label: "Opened bbc.com", at: 10 },
        { id: "m1", state: "done", label: "first", at: 15, kind: "steer" },
        { id: "m2", state: "done", label: "second", at: 15, kind: "steer" },
        { id: "b", state: "done", label: "Opened apnews.com", at: 20 },
      ],
    });
    expect(bubbles(t)).toEqual(["you:first:15", "you:second:15"]);
    expect(threadOf(t).map((e) => e.kind)).toEqual(["work", "in", "in", "work"]);
  });
});

// The window a live task heard is its newest steps; the journal holds the whole record. The two meet by the record's order, never by time: a message is
// stamped when it was sent and the step it follows when it ended, and messages sent in one moment share a time.
describe("a live task's heard window against the journal's whole record", () => {
  const rec = (id: string, at: number, kind?: "steer" | "told", label = id) => ({ id, label, at, state: "done" as const, ...(kind ? { kind } : {}) });
  const whole = (steps: ReturnType<typeof rec>[]) => detailOf(steps.map((s) => ({ id: s.id, label: s.label, at: s.at, ...(s.kind ? { kind: s.kind } : {}) })));
  const merged = (record: ReturnType<typeof rec>[], from: string) => {
    const window = record.slice(record.findIndex((s) => s.id === from));
    const heard = taskIn(
      book([going(asRun(window.map((s) => ({ id: s.id, label: s.label, at: s.at, ...(s.kind ? { kind: s.kind } : {}) }))))]),
      NONE,
      "r",
      NAMES,
    ) as Task;
    return (readOf(heard, { kind: "ready", task: taskFromDetail(whole(record)) }) as { task: Task }).task;
  };

  test("a window that starts on a message keeps the step before it, though that step ended later than the message was sent", () => {
    // a ended at 10, b ended at 20, the person's words went in at 15 (after b began, before it ended), c ended at 30
    const record = [rec("a", 10), rec("b", 20), rec("m1", 15, "steer", "one"), rec("c", 30)];
    const task = merged(record, "m1");
    expect(task.steps.map((s) => s.id)).toEqual(["a", "b", "m1", "c"]);
    expect(bubbles(task)).toEqual(["you:one:15"]);
  });

  test("two messages sent in one moment, split by the window, are both bubbles, and so is the step between", () => {
    const record = [rec("a", 10), rec("b", 20), rec("m1", 15, "steer", "one"), rec("m2", 15, "steer", "two"), rec("c", 30)];
    const task = merged(record, "m2");
    expect(task.steps.map((s) => s.id)).toEqual(["a", "b", "m1", "m2", "c"]);
    expect(bubbles(task)).toEqual(["you:one:15", "you:two:15"]);
  });

  test("a window that shares nothing with the journal falls back to the time of the first step it heard", () => {
    const heard = taskIn(book([going(asRun([{ id: "x", label: "Opened x", at: 50 }]))]), NONE, "r", NAMES) as Task;
    const shown = readOf(heard, { kind: "ready", task: taskFromDetail(whole([rec("a", 10), rec("m1", 15, "steer", "one"), rec("z", 60)])) }) as { task: Task };
    expect(shown.task.steps.map((s) => s.id)).toEqual(["a", "m1", "x"]);
  });

  test("in that fallback a step stamped at the very moment of the first one heard is not before it", () => {
    const heard = taskIn(book([going(asRun([{ id: "x", label: "Opened x", at: 50 }]))]), NONE, "r", NAMES) as Task;
    const shown = readOf(heard, { kind: "ready", task: taskFromDetail(whole([rec("a", 10), rec("t", 50), rec("z", 60)])) }) as { task: Task };
    expect(shown.task.steps.map((s) => s.id)).toEqual(["a", "x"]);
  });
});
