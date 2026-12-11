// What a linked chat's list of runs does to the browser tasks (./follow-runs.ts, wired by ./live.ts): a task the list no longer holds ends as done once the
// list is your Sylo's, and not before, and not for a sealed Sylo; and the unlink stops it.
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";

import { BrowserTasks } from "../../../../core/browser/tasks";
import type { ChatStore as CoreChat } from "../../../../core/chat/store";
import { followRuns } from "./follow-runs";

const AT = Date.UTC(2026, 9, 27, 12, 0, 0);
const run = (runId: string, change: Partial<Run> = {}): Run => ({
  runId,
  title: "Filling the cart",
  state: "running",
  startedAt: AT,
  kind: "browser",
  ...change,
});

type Snapshot = { runs: readonly Run[]; isSynced: boolean; isSyncHeld: boolean };

/** A chat that holds only what the link reads: a snapshot, and who to tell when it changes. */
function chatOf(first: Snapshot) {
  let snapshot = first;
  const listeners = new Set<() => void>();
  const chat = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as Pick<CoreChat, "getSnapshot" | "subscribe">;
  return {
    chat,
    listeners: () => listeners.size,
    change: (next: Partial<Snapshot>) => {
      snapshot = { ...snapshot, ...next };
      for (const listener of [...listeners]) listener();
    },
  };
}

describe("a linked chat's list of runs", () => {
  it("reads the list at once, and ends a task the list no longer holds only once the list is your Sylo's", () => {
    const tasks = new BrowserTasks(() => AT);
    const c = chatOf({ runs: [run("run-1")], isSynced: false, isSyncHeld: false });
    const unfollow = followRuns(c.chat, tasks);
    expect(tasks.get("run-1")?.ended).toBeUndefined();
    // the connection is back, its sync not over: the list is not yet your Sylo's, so a task missing from it is not over
    c.change({ runs: [] });
    expect(tasks.get("run-1")?.ended).toBeUndefined();
    // the sync ends, and still does not list it: it ended while this device was away
    c.change({ isSynced: true });
    // one list leaving it out only marks it: a hand-over held on it is still there
    expect(tasks.get("run-1")?.ended).toBeUndefined();
    // a later sync still leaving it out ends it
    c.change({ isSynced: false });
    c.change({ isSynced: true });
    expect(tasks.get("run-1")?.ended).toMatchObject({ outcome: "done" });
    unfollow();
  });

  it("leaves a task alone for a sealed Sylo, whose sync read nothing", () => {
    const tasks = new BrowserTasks(() => AT);
    const c = chatOf({ runs: [run("run-1")], isSynced: true, isSyncHeld: false });
    followRuns(c.chat, tasks);
    c.change({ runs: [], isSyncHeld: true });
    expect(tasks.get("run-1")?.ended).toBeUndefined();
  });

  it("keeps a task the list still holds, and reads each change of the list", () => {
    const tasks = new BrowserTasks(() => AT);
    const c = chatOf({ runs: [run("run-1")], isSynced: true, isSyncHeld: false });
    followRuns(c.chat, tasks);
    c.change({ runs: [run("run-1", { label: "On the checkout page" })] });
    expect(tasks.get("run-1")?.ended).toBeUndefined();
    expect(tasks.get("run-1")?.label).toBe("On the checkout page");
  });

  it("does not read a snapshot that brings the same list and the same sync again (each word of a reply makes one)", () => {
    const seen = vi.fn();
    const c = chatOf({ runs: [run("run-1")], isSynced: true, isSyncHeld: false });
    followRuns(c.chat, { seen });
    expect(seen).toHaveBeenCalledTimes(1);
    c.change({});
    c.change({});
    expect(seen).toHaveBeenCalledTimes(1);
    c.change({ isSynced: false });
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenLastCalledWith(expect.anything(), false, 1);
  });

  it("stops listening when unlinked", () => {
    const tasks = new BrowserTasks(() => AT);
    const c = chatOf({ runs: [run("run-1")], isSynced: true, isSyncHeld: false });
    const unfollow = followRuns(c.chat, tasks);
    expect(c.listeners()).toBe(1);
    unfollow();
    expect(c.listeners()).toBe(0);
    c.change({ runs: [] });
    expect(tasks.get("run-1")?.ended).toBeUndefined();
  });
});
