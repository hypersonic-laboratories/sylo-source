// The person's Hand back on this device: "You handed it back" is written here only for a hold this device's view took or asked for. A press on a hold
// it never took is your Sylo's to accept (it refuses one while another device drives), and until its own update comes nothing here says it ended.

import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { handBackFromView } from "./hand-back.ts";
import { BrowserTasks } from "./tasks.ts";
import type { BrowserViews } from "./views.ts";

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);
const held: Run = { runId: "run-1", title: "Filling the cart", state: "waiting", startedAt: AT, kind: "browser", control: "person" };

function setup(state: { holdsControl: boolean; wantsControl: boolean } | undefined) {
  const tasks = new BrowserTasks(() => AT);
  tasks.seen([held]);
  const calls: string[] = [];
  const views = {
    stateOf: () => state,
    use: () => ({
      giveBack: (asked?: boolean) => void calls.push(`giveBack ${asked === true}`),
      release: () => void calls.push("release"),
    }),
  } as unknown as BrowserViews;
  return { tasks, views, calls };
}

describe("handing back from this device", () => {
  it("asks your Sylo for a hold this view never took, and writes no 'handed back' of its own, which it may refuse", () => {
    const t = setup({ holdsControl: false, wantsControl: false });
    expect(handBackFromView(t.tasks, t.views, "run-1", undefined, true)).toBe(true);
    expect(t.calls).toEqual(["giveBack true", "release"]);
    expect(t.tasks.get("run-1")?.handedBack).toBeUndefined();
  });

  it("writes it for a hold this view took or asked for", () => {
    for (const state of [
      { holdsControl: true, wantsControl: true },
      { holdsControl: false, wantsControl: true },
    ]) {
      const t = setup(state);
      expect(handBackFromView(t.tasks, t.views, "run-1", undefined, true)).toBe(true);
      expect(t.tasks.get("run-1")?.handedBack).toBeDefined();
    }
  });

  it("does nothing for a view that does not hold or want control unless asked, for no view, and for a task nobody holds", () => {
    const watching = setup({ holdsControl: false, wantsControl: false });
    expect(handBackFromView(watching.tasks, watching.views, "run-1", undefined, false)).toBe(false);
    const none = setup(undefined);
    expect(handBackFromView(none.tasks, none.views, "run-1", undefined, true)).toBe(false);
    const free = setup({ holdsControl: false, wantsControl: false });
    free.tasks.heard({ kind: "run_update", run: { runId: "run-1", title: held.title, state: "running", startedAt: AT, kind: "browser" } });
    expect(handBackFromView(free.tasks, free.views, "run-1", undefined, true)).toBe(false);
    expect([watching.calls, none.calls, free.calls]).toEqual([[], [], []]);
  });
});
