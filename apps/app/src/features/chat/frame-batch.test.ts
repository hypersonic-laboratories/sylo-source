import { describe, expect, it, vi } from "vitest";
import { frameBatch } from "./frame-batch";

/** Frames the test lets pass: each callback waits until `frame()`. */
function frames() {
  let waiting: (() => void)[] = [];
  const nextFrame = (callback: () => void) => {
    waiting.push(callback);
    return () => {
      waiting = waiting.filter((each) => each !== callback);
    };
  };
  const frame = () => {
    const due = waiting;
    waiting = [];
    for (const callback of due) callback();
  };
  return { nextFrame, frame, waiting: () => waiting.length };
}

describe("drawing at most once a frame", () => {
  it("runs once at the next frame however often it's asked before", () => {
    const f = frames();
    const run = vi.fn();
    const batch = frameBatch(run, f.nextFrame);
    for (let token = 0; token < 200; token += 1) batch.soon();
    expect(run).not.toHaveBeenCalled();
    expect(f.waiting()).toBe(1);
    f.frame();
    expect(run).toHaveBeenCalledTimes(1);
    batch.soon();
    f.frame();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("runs at once when asked to, and not again at the frame for what it already drew", () => {
    const f = frames();
    const run = vi.fn();
    const batch = frameBatch(run, f.nextFrame);
    batch.soon();
    batch.now();
    expect(run).toHaveBeenCalledTimes(1);
    f.frame();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("draws again at the next frame when asked while drawing", () => {
    const f = frames();
    let batch: ReturnType<typeof frameBatch> | undefined;
    let runs = 0;
    batch = frameBatch(() => {
      runs += 1;
      // what the draw sends changes the chat again, which asks for another
      if (runs === 1) batch?.soon();
    }, f.nextFrame);
    batch.soon();
    f.frame();
    expect(runs).toBe(1);
    f.frame();
    expect(runs).toBe(2);
  });

  it("runs nothing more once cancelled", () => {
    const f = frames();
    const run = vi.fn();
    const batch = frameBatch(run, f.nextFrame);
    batch.soon();
    batch.cancel();
    f.frame();
    expect(run).not.toHaveBeenCalled();
  });

  it("waits a frame's time where the platform has no frames to wait for", () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn();
      const batch = frameBatch(run);
      batch.soon();
      batch.soon();
      vi.advanceTimersByTime(20);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps draws a gap apart while asked to, the first one at the next frame", () => {
    const f = frames();
    let clock = 0;
    let timers: { at: number; callback: () => void }[] = [];
    const later = (callback: () => void, ms: number) => {
      const timer = { at: clock + ms, callback };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    };
    const pass = (ms: number) => {
      clock += ms;
      const due = timers.filter((each) => each.at <= clock);
      timers = timers.filter((each) => each.at > clock);
      for (const each of due) each.callback();
    };
    let gap = 80;
    const run = vi.fn();
    const batch = frameBatch(run, f.nextFrame, { gapMs: () => gap, clock: () => clock, later });
    batch.soon();
    f.frame();
    expect(run).toHaveBeenCalledTimes(1);
    // a word every 16 ms: the next draw waits out the gap, then a frame
    for (let word = 0; word < 4; word += 1) {
      pass(16);
      batch.soon();
      f.frame();
    }
    expect(run).toHaveBeenCalledTimes(1);
    pass(16);
    expect(run).toHaveBeenCalledTimes(1);
    f.frame();
    expect(run).toHaveBeenCalledTimes(2);
    // a draw asked for at once is not held by the gap, and the waiting one goes
    batch.soon();
    batch.now();
    expect(run).toHaveBeenCalledTimes(3);
    pass(100);
    f.frame();
    expect(run).toHaveBeenCalledTimes(3);
    // no gap: a frame apart again
    gap = 0;
    batch.soon();
    f.frame();
    expect(run).toHaveBeenCalledTimes(4);
  });
});
