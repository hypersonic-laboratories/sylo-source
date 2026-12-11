import { describe, expect, test } from "vitest";
import { TASK_IS_THE_ASK } from "./runs.ts";

// A person who writes "start a task for X" gets that task started by their conversation. The task reads their words as they wrote them, so it must know it is the
// task: one that tries to start another is refused, and told the refusal is nothing to report (it once told them "Probe 1 isn't running" of a task that was).
describe("a task whose person's words say to start a task", () => {
  test("a task that tries to start one anyway is told the job is its own, in words that name nothing of the start to report", () => {
    expect(TASK_IS_THE_ASK).toMatch(/^You are the task they asked for/);
    expect(TASK_IS_THE_ASK).toContain("Never tell them a task could not start");
  });
});
