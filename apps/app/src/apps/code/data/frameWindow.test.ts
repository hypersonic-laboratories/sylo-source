import { describe, expect, it } from "vitest";

import { createFrameWindow, type WindowClock } from "./frameWindow";

function clockOf() {
  let t = 1000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 0;
  const clock: WindowClock = {
    now: () => t,
    set: (fn, ms) => {
      const id = next++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clear: (h) => {
      const i = timers.findIndex((x) => x.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const first = timers[0];
      if (!first || first.at > end) break;
      timers.shift();
      t = first.at;
      first.fn();
    }
    t = end;
  };
  return { clock, advance };
}

describe("a window of frames", () => {
  it("lets the first frame go at once and a burst after it go together at the window's end, in order", () => {
    const { clock, advance } = clockOf();
    const seen: number[][] = [];
    const w = createFrameWindow<number>(100, (f) => seen.push(f), clock);
    w.push(0);
    expect(seen).toEqual([[0]]);
    for (let i = 1; i <= 50; i++) {
      w.push(i);
      advance(1);
    }
    expect(seen).toEqual([[0]]);
    advance(100);
    expect(seen.length).toBe(2);
    expect(seen[1]).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("goes at once again once the window has passed with nothing waiting", () => {
    const { clock, advance } = clockOf();
    const seen: number[][] = [];
    const w = createFrameWindow<number>(100, (f) => seen.push(f), clock);
    w.push(1);
    advance(500);
    w.push(2);
    expect(seen).toEqual([[1], [2]]);
  });

  it("flush hands over what waits before anything that must not overtake it, and cancel drops it", () => {
    const { clock, advance } = clockOf();
    const seen: number[][] = [];
    const w = createFrameWindow<number>(100, (f) => seen.push(f), clock);
    w.push(1);
    w.push(2);
    w.push(3);
    w.flush();
    expect(seen).toEqual([[1], [2, 3]]);
    w.push(4);
    w.push(5);
    w.cancel();
    advance(1000);
    expect(seen).toEqual([[1], [2, 3]]);
  });
});
