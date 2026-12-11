// The keeper (./keeper.ts) writes the paint slot only while the main chat stands at its newest message, quietly, and stops for good at a wipe.
import { describe, expect, it } from "vitest";
import type { PaintSlot } from "../../core/cache/paint-slot.ts";
import { type KeeperDeps, QUIET_MS, startKeeper } from "./keeper.ts";

const slot = (text: string): PaintSlot => ({ v: 1, at: 1, minor: 273, width: "compact", scheme: "dark", style: "", tree: [text] });

/** A page the test drives: timers fire when told, listeners are the test's. */
function rig(initial: { open?: boolean; atEnd?: boolean; text?: string | undefined } = {}) {
  const state = {
    open: initial.open ?? true,
    atEnd: initial.atEnd ?? true,
    text: "text" in initial ? initial.text : "hello",
    written: [] as PaintSlot[],
    writes: true,
  };
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const on = {
    change: new Set<() => void>(),
    atEnd: new Set<() => void>(),
    hidden: new Set<() => void>(),
    wipe: new Set<() => void>(),
  };
  const listening = (set: Set<() => void>) => (listener: () => void) => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const deps: KeeperDeps = {
    take: () => (state.text === undefined ? undefined : slot(state.text)),
    write: (made) => {
      if (state.writes) state.written.push(made);
      return state.writes;
    },
    isOpen: () => state.open,
    isChatAtEnd: () => state.atEnd,
    onChatAtEnd: listening(on.atEnd),
    onChange: listening(on.change),
    onHidden: listening(on.hidden),
    onWipe: listening(on.wipe),
    idle: (run) => {
      const timer = { run, ms: -1, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    later: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  };
  /** Fires every timer still live, in order, including the ones they make. */
  const flush = () => {
    for (let n = 0; n < timers.length; n += 1) {
      const timer = timers[n];
      if (timer?.live) {
        timer.live = false;
        timer.run();
      }
    }
  };
  const fire = (set: Set<() => void>) => {
    for (const listener of [...set]) listener();
  };
  return { state, timers, on, deps, flush, fire };
}

describe("the keeper", () => {
  it("writes the snapshot after the page has been quiet, when the browser is idle", () => {
    const r = rig();
    startKeeper(r.deps);
    expect(r.timers[0]?.ms).toBe(QUIET_MS);
    expect(r.state.written).toHaveLength(0);
    r.flush();
    expect(r.state.written.map((made) => made.tree)).toEqual([["hello"]]);
  });

  it("writes nothing while the chat is not at its newest message (another screen, a side chat, scrolled up, empty)", () => {
    const r = rig({ atEnd: false });
    startKeeper(r.deps);
    r.flush();
    expect(r.state.written).toHaveLength(0);
    r.state.atEnd = true;
    r.fire(r.on.atEnd);
    r.flush();
    expect(r.state.written).toHaveLength(1);
  });

  it("writes nothing into a cache that is closed, and nothing when the page should not be kept (a dialog open, over the limits)", () => {
    const r = rig({ open: false });
    startKeeper(r.deps);
    r.flush();
    expect(r.state.written).toHaveLength(0);
    r.state.open = true;
    r.state.text = undefined;
    r.fire(r.on.change);
    r.flush();
    expect(r.state.written).toHaveLength(0);
  });

  it("waits for quiet: each change starts the wait again", () => {
    const r = rig();
    startKeeper(r.deps);
    const first = r.timers[0];
    r.fire(r.on.change);
    expect(first?.live).toBe(false);
    expect(r.timers.filter((timer) => timer.live && timer.ms === QUIET_MS)).toHaveLength(1);
  });

  it("does not write an unchanged page again", () => {
    const r = rig();
    startKeeper(r.deps);
    r.flush();
    r.fire(r.on.change);
    r.flush();
    expect(r.state.written).toHaveLength(1);
    r.state.text = "changed";
    r.fire(r.on.change);
    r.flush();
    expect(r.state.written).toHaveLength(2);
  });

  it("tries again when a write is refused", () => {
    const r = rig();
    r.state.writes = false;
    startKeeper(r.deps);
    r.flush();
    r.state.writes = true;
    r.fire(r.on.change);
    r.flush();
    expect(r.state.written).toHaveLength(1);
  });

  it("writes at once when the tab goes hidden", () => {
    const r = rig();
    startKeeper(r.deps);
    r.fire(r.on.hidden);
    expect(r.state.written).toHaveLength(1);
  });

  it("stops for good at a wipe: nothing of the last owner reaches the next one's shelf", () => {
    const r = rig();
    startKeeper(r.deps);
    r.fire(r.on.wipe);
    r.flush();
    r.fire(r.on.change);
    r.fire(r.on.hidden);
    r.fire(r.on.atEnd);
    r.flush();
    expect(r.state.written).toHaveLength(0);
    expect(r.on.change.size + r.on.hidden.size + r.on.atEnd.size).toBe(0);
  });

  it("stops when told, and lets go of everything it listened to", () => {
    const r = rig();
    const stop = startKeeper(r.deps);
    stop();
    r.flush();
    expect(r.state.written).toHaveLength(0);
    expect(r.on.change.size + r.on.hidden.size + r.on.atEnd.size + r.on.wipe.size).toBe(0);
  });
});
