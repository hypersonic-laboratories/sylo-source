// The browser tasks waiting on a hand-over, in the chat that owns each: what the sidebar's dot, the Chat badge and "Needs you" read.
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowserTasks } from "@/core/browser/tasks";

const state = { tasks: new BrowserTasks(() => 1) as BrowserTasks, book: { going: [] as { runId: string; thread: string | null }[], ended: [] } };
vi.mock("./use-task", () => ({ browserTasksNow: () => state.tasks }));
vi.mock("@/features/things/run-link", () => ({ useRuns: { getState: () => ({ book: state.book }) } }));

const base = { runId: "run-1", title: "Book it", startedAt: 1, kind: "browser" as const };
const run = { ...base, state: "waiting" as const, handover: true as const };

describe("hand-overs waiting, by the chat that owns the task", () => {
  afterEach(() => {
    state.tasks = new BrowserTasks(() => 1);
    state.book = { going: [], ended: [] };
  });

  it("names the run book's chat for a task whose own frame carried none, and drops one the run book lists as going on without a wait", async () => {
    const { handoffsNow } = await import("./handoffs");
    state.tasks.seen([run]);
    state.book = { going: [{ runId: "run-1", thread: "side-1" }], ended: [] };
    expect(handoffsNow()).toEqual([{ runId: "run-1", thread: "side-1" }]);
    state.tasks.seen([{ ...base, state: "running" as const }]);
    expect(handoffsNow()).toEqual([]);
  });
});
