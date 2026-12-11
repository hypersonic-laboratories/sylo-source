// The edge's record of which Chrome window a task works in is rebuilt from the list of windows the extension gives each time its link is admitted: the extension
// is the one that knows which windows exist. A task keeps a window the extension still has, whichever worker `start` the record was made under; a window the
// extension no longer has (a worker that started again with a new driver, a window closed while the link was down) is given anew by the task's next call, and
// no task is ever given another task's window.
import { describe, expect, it } from "vitest";
import { ChromeSessions } from "./chrome-session.ts";
import type { Kept } from "./life.ts";
import { Windows } from "./windows.ts";

function memory(): Kept {
  const map = new Map<string, unknown>();
  return { get: (key) => map.get(key), put: (key, value) => void map.set(key, value), delete: (key) => map.delete(key) };
}

function chrome(options: { start?: () => string | undefined } = {}): {
  windows: Windows;
  at: { start: string | undefined; opened: number };
} {
  const at: { start: string | undefined; opened: number } = { start: "start-A", opened: 1 };
  const windows = new Windows({
    kept: memory(),
    key: "chrome.windows",
    start: options.start ?? (() => at.start),
    own: async (op) =>
      op === "window_new" ? { outcome: "done", text: JSON.stringify({ window: `w${++at.opened}`, tab: "t1" }) } : { outcome: "done", text: "{}" },
    supported: () => true,
    failed: (error) => {
      throw error;
    },
  });
  return { windows, at };
}

describe("the edge's windows of the person's Chrome, rebuilt from the extension's list", () => {
  it("keeps each task's window when the extension lists it under a new start, so a task that called first is not given another's and a view still finds its window", async () => {
    const { windows, at } = chrome();
    // the watched task works in the first window, the other task in a window of its own
    expect(await windows.of("run-watched")).toEqual({});
    expect(await windows.of("run-other")).toEqual({ window: "w2" });
    // the link drops and the extension's worker is admitted again under a new start, still with both windows; the other task's next call comes first
    at.start = "start-B";
    windows.reconcile("start-B", ["w1", "w2"]);
    expect(await windows.of("run-other")).toEqual({ window: "w2" });
    expect(windows.peek("run-watched")).toEqual({});
  });

  it("drops the windows the extension no longer has: a worker that started again has a new driver, and its tasks are given windows anew", async () => {
    const { windows, at } = chrome();
    await windows.of("run-watched");
    await windows.of("run-other");
    at.start = "start-B";
    windows.reconcile("start-B", []);
    expect(windows.peek("run-watched")).toBeUndefined();
    expect(windows.peek("run-other")).toBeUndefined();
    // the first to call is given the first window; the next opens one of its own
    expect(await windows.of("run-other")).toEqual({});
    expect(await windows.of("run-watched")).toEqual({ window: "w3" });
  });

  it("drops only the window that is gone, on the same start too (a window closed while the link was down, a driver let go of with the link)", async () => {
    const { windows } = chrome();
    await windows.of("run-a");
    await windows.of("run-b");
    await windows.of("run-c");
    windows.reconcile("start-A", ["w1", "w3"]);
    expect(windows.peek("run-a")).toEqual({});
    expect(windows.peek("run-b")).toBeUndefined();
    expect(windows.peek("run-c")).toEqual({ window: "w3" });
  });

  it("keeps the mark that the first window is gone for the start it was made under, and clears it under a new one", async () => {
    const { windows, at } = chrome();
    await windows.of("run-a");
    await windows.firstWindowGone();
    // no task is given the first window again, whoever asks: the next one opens a window of its own
    expect(await windows.of("run-b")).toEqual({ window: "w2" });
    windows.reconcile("start-A", ["w2"]);
    expect(await windows.of("run-c")).toEqual({ window: "w3" });
    at.start = "start-B";
    windows.reconcile("start-B", []);
    expect(await windows.of("run-d")).toEqual({});
  });

  it("gives an ended task no window, and none while no browser worker is connected", async () => {
    const { windows, at } = chrome();
    await windows.of("run-a");
    at.start = undefined;
    expect(await windows.of("run-c")).toBe("unreachable");
    at.start = "start-A";
    await windows.release("run-a");
    expect(await windows.of("run-a")).toBe("unreachable");
    expect(windows.peek("run-a")).toBeUndefined();
  });

  it("does nothing for a browser that has no record, or a record of a box the person's Chrome never had", () => {
    const { windows } = chrome();
    windows.reconcile("start-A", ["w1"]);
    expect(windows.peek("anyone")).toBeUndefined();
  });
});

// D2 and F4: a claim in the session record is live only. A task that ends or leaves loses it in that very turn, and the Chrome is told the windows it should have, now
// while linked and at every admission, instead of being asked to close one: a close that a bounce of the link loses is no longer a window left behind.
describe("the windows of the person's Chrome, kept in the session record", () => {
  const host = "chrome-a";

  function session(windows: Record<string, { window: string | null }>, lost = false) {
    const kept = memory();
    const sessions = new ChromeSessions(kept);
    sessions.admit(host, { start: "start-A", calls: true, resumes: true, listed: [], now: 0 });
    kept.put(`chrome.session.${host}`, { ...sessions.get(host), windows });
    const asked: string[] = [];
    const told: string[][] = [];
    const windowsOf = new Windows({
      kept,
      store: sessions.windows(() => host),
      changed: () => void told.push([...sessions.desired(host).windows]),
      start: () => "start-A",
      own: async (op: string, args: Record<string, unknown>) => {
        asked.push(`${op} ${String(args.window ?? "")}`.trim());
        if (op === "window_close" && lost) {
          return { outcome: "lost" };
        }
        return op === "window_new" ? { outcome: "done", text: JSON.stringify({ window: "w3", tab: "t1" }) } : { outcome: "done", text: "{}" };
      },
      supported: () => true,
      failed: (error: unknown) => {
        throw error;
      },
    } as never);
    return { sessions, windows: windowsOf, asked, told };
  }

  it("drops the claim of a run that ended in that turn and tells the Chrome the windows it should have: the first window is free for the next task", async () => {
    const { sessions, windows, asked, told } = session({ stopped: { window: null }, other: { window: "w2" } });
    await windows.release("stopped", true);
    expect(sessions.get(host)?.windows).toEqual({ other: { window: "w2" } });
    expect(told).toEqual([["w2"]]);
    expect(asked).toEqual([]);
    expect(await windows.of("next")).toEqual({});
    expect(windows.peek("other")).toEqual({ window: "w2" });
  });

  it("the last task's end leaves no window in the desired set, the first one too", async () => {
    const { sessions, windows, told } = session({ only: { window: null } });
    await windows.release("only", true);
    expect(sessions.get(host)?.windows).toEqual({});
    expect(told).toEqual([[]]);
    expect(sessions.desired(host).windows).toEqual([]);
  });

  it("keeps only the claims whose window the browser lists, and a claim an earlier edge marked ended is none", async () => {
    const { sessions, windows } = session({ gone: { window: "w3" }, kept: { window: "w2" }, ended: { window: "w4", run: "ended" } as never });
    windows.reconcile("start-A", ["w1", "w2", "w4"]);
    expect(sessions.get(host)?.windows).toEqual({ kept: { window: "w2" } });
    expect(windows.peek("ended")).toBeUndefined();
    expect(sessions.desired(host, ["w1", "w2", "w4"]).windows).toEqual(["w2"]);
  });

  it("a task that moved to Sylo's own browser with its close lost leaves no window in the next admission's desired set", async () => {
    const { sessions, windows } = session({ moved: { window: "w2" }, other: { window: null } }, true);
    await windows.leave("moved", true);
    sessions.admit(host, { start: "start-A", calls: true, resumes: true, listed: [], windows: ["w1", "w2"], now: 1 });
    windows.reconcile("start-A", ["w1", "w2"]);
    expect(sessions.desired(host)).toMatchObject({ views: [], windows: ["w1"] });
  });
});
