import { describe, expect, it } from "vitest";
import { createLayoutEpoch, type LayoutEpochSource, type LayoutWindow, TRAILING_BUMP_MS, WEB_SETTLE_MS } from "./layout-epoch";

/** Dimensions and a clock, by hand: `fire` is a change event, `advance` moves time. */
function rig(first: LayoutWindow, options: { web?: boolean } = {}) {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const handlers = new Set<(window?: LayoutWindow) => void>();
  let current = first;
  const source: LayoutEpochSource = {
    read: () => current,
    subscribe: (onEvent) => {
      handlers.add(onEvent);
      return () => handlers.delete(onEvent);
    },
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id as number);
    },
    ...(options.web ? { web: true } : {}),
  };
  const epoch = createLayoutEpoch(source);
  return {
    epoch,
    handlers,
    timers,
    /** A change event carrying `window` (what Dimensions does: the value is already set when listeners hear). */
    fire(window: LayoutWindow) {
      current = window;
      for (const handler of [...handlers]) handler(window);
    },
    advance(ms: number) {
      const to = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= to).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
      }
      now = to;
    },
  };
}

const PORTRAIT = { width: 412, fontScale: 1 };
const BIG = { width: 412, fontScale: 2 };

describe("the layout count", () => {
  it("goes up for each change event, so 1.0 -> 2.0 -> 1.0 read at once is two changes and not none", () => {
    const { epoch, fire, advance } = rig(PORTRAIT);
    const before = epoch.get();
    fire(BIG);
    fire(PORTRAIT);
    expect(epoch.get() - before).toBe(2);
    advance(TRAILING_BUMP_MS);
    expect(epoch.get()).toBe(before + 3);
  });

  it("does not for an event that carries the width and text size of the one before (a no-op)", () => {
    const { epoch, fire, timers } = rig(PORTRAIT);
    fire({ ...PORTRAIT });
    expect(epoch.get()).toBe(0);
    expect(timers.size).toBe(0);
    fire(BIG);
    const at = epoch.get();
    fire({ ...BIG });
    expect(epoch.get()).toBe(at);
  });

  it("compares with the previous event, not with what anyone drew: a flip and back counts both ways", () => {
    const { epoch, fire } = rig(PORTRAIT);
    fire(BIG);
    expect(epoch.get()).toBe(1);
    fire(PORTRAIT);
    expect(epoch.get()).toBe(2);
    fire(BIG);
    expect(epoch.get()).toBe(3);
  });

  it("counts a rotation (width) and a text size separately, and a change of less than a point or a hundredth is noise", () => {
    const { epoch, fire } = rig(PORTRAIT);
    fire({ width: 914, fontScale: 1 });
    expect(epoch.get()).toBe(1);
    fire({ width: 914.3, fontScale: 1.001 });
    expect(epoch.get()).toBe(1);
    fire({ width: 914, fontScale: 1.3 });
    expect(epoch.get()).toBe(2);
  });

  it("reads Dimensions when the event carries nothing", () => {
    const { epoch, handlers, fire } = rig(PORTRAIT);
    fire(BIG);
    for (const handler of handlers) handler();
    expect(epoch.get()).toBe(1);
  });

  it("counts once more two frames after the last change event, and that is pushed back by another change", () => {
    const { epoch, fire, advance } = rig(PORTRAIT);
    fire(BIG);
    advance(TRAILING_BUMP_MS - 1);
    expect(epoch.get()).toBe(1);
    fire(PORTRAIT);
    expect(epoch.get()).toBe(2);
    advance(TRAILING_BUMP_MS - 1);
    expect(epoch.get()).toBe(2);
    advance(1);
    expect(epoch.get()).toBe(3);
    advance(1000);
    expect(epoch.get()).toBe(3);
  });

  it("tells whoever follows it at every count, and lets go", () => {
    const { epoch, fire, advance } = rig(PORTRAIT);
    const seen: number[] = [];
    const stop = epoch.subscribe(() => seen.push(epoch.get()));
    fire(BIG);
    advance(TRAILING_BUMP_MS);
    stop();
    fire(PORTRAIT);
    expect(seen).toEqual([1, 2]);
  });

  describe("on the web", () => {
    it("counts once when a drag has held still for the settle time, not at every pixel of it", () => {
      const { epoch, fire, advance } = rig(PORTRAIT, { web: true });
      for (const width of [420, 440, 500, 600, 700]) {
        fire({ width, fontScale: 1 });
        advance(50);
      }
      expect(epoch.get()).toBe(0);
      advance(WEB_SETTLE_MS - 50);
      expect(epoch.get()).toBe(1);
      advance(5000);
      expect(epoch.get()).toBe(1);
    });

    it("counts a second settled drag again", () => {
      const { epoch, fire, advance } = rig(PORTRAIT, { web: true });
      fire({ width: 800, fontScale: 1 });
      advance(WEB_SETTLE_MS);
      fire({ width: 412, fontScale: 1 });
      advance(WEB_SETTLE_MS);
      expect(epoch.get()).toBe(2);
    });
  });

  it("stops listening when disposed", () => {
    const { epoch, handlers, fire } = rig(PORTRAIT);
    epoch.dispose();
    expect(handlers.size).toBe(0);
    fire(BIG);
    expect(epoch.get()).toBe(0);
  });
});
