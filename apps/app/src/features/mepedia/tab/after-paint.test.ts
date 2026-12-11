import { describe, expect, it } from "vitest";

import { afterPaint } from "./after-paint";

/** Frames and timers the test runs by hand. */
function clock() {
  const frames: Array<(() => void) | null> = [];
  const timers: Array<{ run: (() => void) | null; ms: number }> = [];
  return {
    via: {
      frame: (run: () => void) => {
        frames.push(run);
        const i = frames.length - 1;
        return () => {
          frames[i] = null;
        };
      },
      timeout: (run: () => void, ms: number) => {
        const t = { run: run as (() => void) | null, ms };
        timers.push(t);
        return () => {
          t.run = null;
        };
      },
    },
    nextFrame: () => {
      const due = frames.splice(0).filter((f): f is () => void => f !== null);
      for (const f of due) f();
    },
    timers,
  };
}

describe("afterPaint", () => {
  it("does not run in the first frame, and runs in the one after it", () => {
    const c = clock();
    let ran = 0;
    afterPaint(() => ran++, c.via);
    expect(ran).toBe(0);
    c.nextFrame();
    expect(ran).toBe(0);
    c.nextFrame();
    expect(ran).toBe(1);
  });

  it("runs once, even when the fallback timer fires after the frames", () => {
    const c = clock();
    let ran = 0;
    afterPaint(() => ran++, c.via);
    c.nextFrame();
    c.nextFrame();
    c.timers[0]?.run?.();
    expect(ran).toBe(1);
  });

  it("runs from the fallback timer where no frame comes (a hidden window)", () => {
    const c = clock();
    let ran = 0;
    afterPaint(() => ran++, c.via);
    expect(c.timers[0]?.ms).toBeGreaterThan(0);
    c.timers[0]?.run?.();
    expect(ran).toBe(1);
    c.nextFrame();
    c.nextFrame();
    expect(ran).toBe(1);
  });

  it("does not run once stopped", () => {
    const c = clock();
    let ran = 0;
    const stop = afterPaint(() => ran++, c.via);
    c.nextFrame();
    stop();
    c.nextFrame();
    c.timers[0]?.run?.();
    expect(ran).toBe(0);
  });
});
