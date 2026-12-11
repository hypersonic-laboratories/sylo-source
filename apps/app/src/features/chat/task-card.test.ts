// The words and state of the running-task card, worked out from a helper (features/background/model.ts) alone.
import { describe, expect, test } from "vitest";
import type { Helper } from "../background/model";
import { taskCardView } from "./task-card";

const MIN = 60_000;
const base: Helper = {
  id: "r1",
  title: "Finding hotels in Lisbon",
  state: "working",
  startedAt: 0,
  doing: "Comparing 14 hotels near Alfama",
  doingAt: 0,
  log: [],
  stop: "none",
  helpers: 0,
};

describe("taskCardView", () => {
  test("a run with no step yet is starting, its ring empty", () => {
    const v = taskCardView({ ...base, doing: "Working on it" }, 1000);
    expect(v.state).toBe("working");
    expect(v.progress).toBeUndefined();
  });
  test("working shows the live step and the run's own progress", () => {
    const v = taskCardView({ ...base, progress: 55 }, MIN);
    expect(v).toMatchObject({ state: "working", line: "Comparing 14 hotels near Alfama", progress: 55 });
    expect(v.label).toContain("Finding hotels in Lisbon");
    expect(v.label).toContain("Comparing 14 hotels near Alfama");
  });
  test("it never says n of m: the wire carries no step total", () => {
    const v = taskCardView({ ...base, progress: 55 }, MIN);
    expect(`${v.line} ${v.tail ?? ""}`).not.toMatch(/\d of \d/);
  });
  test("needs you shows the question whole and offers Answer", () => {
    const v = taskCardView({ ...base, state: "asking", question: "Is $240 a night your limit?" }, MIN);
    expect(v).toMatchObject({ state: "asking", line: "Is $240 a night your limit?" });
    expect(v.label).toContain("needs you");
  });
  test("a waiting run with no question says so", () => {
    expect(taskCardView({ ...base, state: "asking", doing: "I need you to answer something" }, MIN).line).toBe("I need you to answer something");
  });
  test("done carries the one line of what it found and how long it took", () => {
    const v = taskCardView({ ...base, state: "done", endedAt: 4 * MIN, doing: "Done", summary: "Found 3 hotels under $240" }, 9 * MIN);
    expect(v).toMatchObject({ state: "done", line: "Found 3 hotels under $240", tail: "4 min" });
  });
  test("failed keeps its line and no time, so Try again has the room", () => {
    const v = taskCardView({ ...base, state: "failed", endedAt: 2 * MIN, doing: "I couldn’t finish this" }, 9 * MIN);
    expect(v).toMatchObject({ state: "failed", line: "I couldn’t finish this" });
    expect(v.tail).toBeUndefined();
  });
  test("stopped is neutral and offers nothing", () => {
    expect(taskCardView({ ...base, state: "stopped", endedAt: MIN, doing: "Stopped" }, 9 * MIN).state).toBe("stopped");
  });
  test("a run the book no longer holds is a quiet link to the task", () => {
    expect(taskCardView(undefined, 0)).toMatchObject({ state: "past" });
  });
});
