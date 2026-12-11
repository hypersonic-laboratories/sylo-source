/** Where the Activity rail folds (./timeline.ts): a few steps are flat, a long task folds each run between two moments, a run with trouble says so. */
import { describe, expect, it } from "vitest";

import type { Task, TaskStep } from "./task.ts";
import { FLAT_STEPS, runWords, timelineOf } from "./timeline.ts";

const AT = 1_000_000;
const step = (n: number, over: Partial<TaskStep> = {}): TaskStep => ({
  id: `s${n}`,
  label: `I’m reading page ${n}`,
  at: AT + n * 1000,
  state: "done",
  kind: "read",
  ...over,
});
const steer = (n: number): TaskStep => ({ id: `m${n}`, label: "Only the official pages", at: AT + n * 1000 + 1, state: "done", kind: "steer" });
const taskOf = (steps: TaskStep[], over: Partial<Task> = {}): Task => ({
  id: "t",
  title: "Read the pages",
  emoji: "📄",
  status: "done",
  now: "Done",
  startedAt: AT,
  endedAt: AT + 100_000,
  steps,
  groups: [],
  wrote: [],
  stop: "none",
  live: false,
  import: false,
  ...over,
});
const range = (from: number, to: number): TaskStep[] => Array.from({ length: to - from + 1 }, (_, i) => step(from + i));
const kinds = (t: Task): string[] => timelineOf(t).map((n) => n.kind);

describe("when the rail folds", () => {
  it("shows every step flat when there are 8 or fewer", () => {
    expect(FLAT_STEPS).toBe(8);
    expect(kinds(taskOf(range(1, 8)))).toEqual(Array(8).fill("step"));
    expect(kinds(taskOf([...range(1, 4), steer(4), ...range(5, 8)]))).toEqual(["step", "step", "step", "step", "moment", "step", "step", "step", "step"]);
  });

  it("folds each run of steps between two moments once there are more than 8", () => {
    expect(kinds(taskOf(range(1, 9)))).toEqual(["run"]);
    const nodes = timelineOf(taskOf([...range(1, 5), steer(5), ...range(6, 10)]));
    expect(nodes.map((n) => n.kind)).toEqual(["run", "moment", "run"]);
    expect(nodes.map((n) => (n.kind === "run" ? n.steps.length : 0))).toEqual([5, 0, 5]);
  });

  it("marks only the last run of a task that failed as the one it ended in", () => {
    const steps = [...range(1, 5), steer(5), ...range(6, 10)];
    const aborted = (t: Task) => timelineOf(t).map((n) => (n.kind === "run" ? n.aborted === true : null));
    expect(aborted(taskOf(steps, { status: "failed" }))).toEqual([false, null, true]);
    expect(aborted(taskOf(steps))).toEqual([false, null, false]);
    expect(aborted(taskOf(steps, { status: "running", live: true }))).toEqual([false, null, false]);
  });

  it("leaves a lone step between two moments as the step, not a run of one", () => {
    expect(kinds(taskOf([...range(1, 8), steer(8), step(9)]))).toEqual(["run", "moment", "step"]);
  });

  it("keeps the brief first and what the task wrote last, and leaves off a closing message the head already says", () => {
    const t = taskOf(range(1, 3), { brief: "Read the pages.", wrote: [{ id: "w", at: AT + 50_000, text: "I read them all." }] });
    expect(kinds(t)).toEqual(["moment", "step", "step", "step", "moment"]);
    expect(kinds({ ...t, steps: range(1, 3) })).not.toContain("run");
    expect(timelineOf(t, "I read them all.").map((n) => n.kind)).toEqual(["moment", "step", "step", "step"]);
  });

  it("puts a task it started for itself on the rail", () => {
    const helper = taskOf(range(1, 2), { id: "h", title: "Helper", startedAt: AT + 1500 });
    expect(kinds(taskOf(range(1, 3), { groups: [helper] }))).toContain("helper");
  });
});

describe("what a folded run says", () => {
  it("counts its steps and names the last one", () => {
    expect(runWords(range(1, 5), undefined)).toEqual({ text: "5 steps · Reading page 5", trouble: undefined, state: "done", failed: false });
  });

  it("stays quiet with a count when steps along the way did not work: the red is theirs, once it opens", () => {
    const steps = [step(1), step(2, { state: "failed", label: "Saturday shows no tables" }), step(3), step(4, { state: "failed", label: "Sunday too" })];
    expect(runWords(steps, undefined)).toEqual({ text: "4 steps · 2 didn’t work", trouble: undefined, state: "done", failed: false });
    expect(runWords([step(1), step(2, { state: "failed" }), step(3)], undefined).text).toBe("3 steps · 1 didn’t work");
  });

  it("is failed, leading with the step that did not work, only when the task ended in it", () => {
    const steps = [step(1), step(2, { state: "failed", label: "Saturday shows no tables" }), step(3), step(4, { state: "failed", label: "Sunday too" })];
    expect(runWords(steps, undefined, true)).toEqual({ text: "4 steps · Saturday shows no tables", trouble: "2 didn’t work", state: "failed", failed: true });
    expect(runWords(range(1, 3), undefined, true)).toMatchObject({ trouble: "Didn’t work", state: "failed", failed: true });
  });

  it("says Stopped for a run with a step the person's Stop cut short, and is not red for it", () => {
    expect(runWords([step(1), step(2, { state: "declined" })], undefined)).toMatchObject({ trouble: "Stopped", state: "declined" });
  });

  it("is going, in the present tense, only while it holds the live step", () => {
    const steps = [step(1), step(2, { state: "running", label: "I’m typing into a textbox" })];
    expect(runWords(steps, "s2")).toMatchObject({ state: "running", text: "2 steps · Typing into a textbox" });
  });

  it("reads a stale running step as done: another step is the live one, or none is", () => {
    const steps = [step(1), step(2, { state: "running", label: "I typed into a textbox" })];
    expect(runWords(steps, "elsewhere")).toMatchObject({ state: "done", text: "2 steps · Typed into a textbox" });
    expect(runWords(steps, undefined).state).toBe("done");
  });

  it("keeps the turning ring and a quiet count when a run holds a failure and the live step", () => {
    const steps = [step(1, { state: "failed", label: "Saturday shows no tables" }), step(2, { state: "running" })];
    expect(runWords(steps, "s2")).toEqual({ text: "2 steps · Reading page 2", trouble: "1 didn’t work", state: "running", failed: false });
  });
});
