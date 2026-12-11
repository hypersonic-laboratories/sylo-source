import { describe, expect, it } from "vitest";

import type { GoingRun, RunBook } from "../things/runs";
import { doingTasks, headerDoing, ROTATE_MS, stepWords } from "./doing";

const going = (runId: string, extra: Partial<GoingRun> = {}): GoingRun => ({
  runId,
  title: "Comparing flights to Lisbon",
  startedAt: 0,
  beats: [],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  ...extra,
});

const book = (...runs: GoingRun[]): RunBook => ({ going: runs, ended: [] });

describe("stepWords", () => {
  it("says a task's first-person step as a line under the name", () => {
    expect(stepWords("I'm comparing 3 fares")).toBe("Comparing 3 fares…");
    expect(stepWords("I’m reading united.com.")).toBe("Reading united.com…");
    expect(stepWords("I am checking seat maps")).toBe("Checking seat maps…");
  });

  it("keeps a line in any other shape as it is", () => {
    expect(stepWords("Waiting for the browser")).toBe("Waiting for the browser");
    expect(stepWords("Je compare 3 tarifs")).toBe("Je compare 3 tarifs");
  });
});

describe("doingTasks", () => {
  it("names this chat's tasks at work by their latest step, with no emoji", () => {
    const tasks = doingTasks(
      book(
        going("a", { emoji: "✈️", label: "I'm comparing 3 fares" }),
        going("b", { steps: [{ stepId: "s", state: "running", label: "I'm reading tap.pt", at: 1 }] as GoingRun["steps"] }),
        going("side", { thread: "t-1", label: "I'm looking at scarves" }),
        going("helper", { parent: "a", label: "I'm checking bags" }),
        going("asks", { state: "waiting", label: "Waiting for you", question: "Which day?" }),
      ),
      null,
    );
    expect(tasks).toEqual([
      { id: "a", line: "Comparing 3 fares…" },
      { id: "b", line: "Reading tap.pt…" },
    ]);
  });

  it("reads a side chat's own tasks there", () => {
    expect(doingTasks(book(going("a"), going("side", { thread: "t-1", emoji: "🧣", label: "I'm looking at scarves" })), "t-1")).toEqual([
      { id: "side", line: "Looking at scarves…" },
    ]);
  });
});

describe("headerDoing", () => {
  const tasks = [
    { id: "a", line: "Comparing 3 fares…" },
    { id: "b", line: "Reading hotel reviews…" },
  ];

  it("says the turn's own step, its writing, a wait on the person and no connection over any task", () => {
    for (const status of ["Checking your calendar…", "Writing…", "Needs you", "Offline"]) expect(headerDoing(status, tasks, 0)).toEqual({ status });
  });

  it("says a task's step, and names it, when the turn has no step of its own, has just ended, or rests", () => {
    for (const status of ["Working on it…", "Done", "Ready"]) expect(headerDoing(status, tasks, 0)).toEqual({ status: tasks[0].line, task: "a" });
  });

  it("moves from one task to the next every ROTATE_MS", () => {
    expect(headerDoing("Ready", tasks, ROTATE_MS).task).toBe("b");
    expect(headerDoing("Ready", tasks, 2 * ROTATE_MS).task).toBe("a");
  });

  it("leaves the turn's words alone when no task is at work", () => {
    expect(headerDoing("Ready", [], 0)).toEqual({ status: "Ready" });
  });
});
