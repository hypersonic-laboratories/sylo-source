import { describe, expect, it } from "vitest";
import { DRAG_PAUSE_MS, dragPath, dragPauseMs, HOLD_MS, holdMs, pathTo, startFor, stepPauseMs } from "./pointer.ts";

/** A random source that walks through fixed values, so a test sees one path and not any. */
function from(values: readonly number[]): () => number {
  let at = 0;
  return () => values[at++ % values.length] as number;
}

describe("a pointer's way to its target", () => {
  it("ends exactly on the target, in whole pixels, with a few steps between", () => {
    for (const seed of [0, 0.25, 0.5, 0.75, 0.99]) {
      const path = pathTo({ x: 40, y: 30 }, { x: 301.5, y: 212 }, from([seed]));
      expect(path.length).toBeGreaterThanOrEqual(3);
      expect(path.length).toBeLessThanOrEqual(4);
      expect(path.at(-1)).toEqual({ x: 301.5, y: 212 });
      for (const point of path.slice(0, -1)) {
        expect(Number.isInteger(point.x) && Number.isInteger(point.y)).toBe(true);
      }
    }
  });

  it("moves forward: every step is nearer the target than the one before, however the curve bends", () => {
    for (const seed of [0, 0.5, 0.99]) {
      const target = { x: 480, y: 260 };
      const path = pathTo({ x: 20, y: 20 }, target, from([seed]));
      const gaps = path.map((point) => Math.hypot(target.x - point.x, target.y - point.y));
      for (let at = 1; at < gaps.length; at++) {
        expect(gaps[at] as number).toBeLessThan(gaps[at - 1] as number);
      }
    }
  });

  it("is not a straight line, and takes more steps for a longer way", () => {
    const short = pathTo({ x: 100, y: 100 }, { x: 130, y: 110 }, from([0.9]));
    const long = pathTo({ x: 10, y: 10 }, { x: 700, y: 500 }, from([0.9]));
    expect(long.length).toBeGreaterThan(short.length);
    // The middle of a long way is off the line between its ends.
    const middle = long[Math.floor(long.length / 2) - 1] as { x: number; y: number };
    const online = 10 + ((middle.x - 10) * 490) / 690;
    expect(Math.abs(middle.y - online)).toBeGreaterThan(1);
  });

  it("does not move a pointer that is already there", () => {
    expect(pathTo({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual([]);
  });

  it("starts a pointer with no place up and to the left of the target, inside the page", () => {
    const start = startFor({ x: 300, y: 200 }, from([0.5]));
    expect(start.x).toBeLessThan(300);
    expect(start.y).toBeLessThan(200);
    expect(startFor({ x: 10, y: 10 }, from([0.99]))).toEqual({ x: 1, y: 1 });
  });

  it("holds a button, and waits between steps, for a human moment that keeps a click under 100 ms", () => {
    for (const seed of [0, 0.5, 0.999]) {
      expect(holdMs(from([seed]))).toBeGreaterThanOrEqual(HOLD_MS.least);
      expect(holdMs(from([seed]))).toBeLessThanOrEqual(HOLD_MS.most);
    }
    // The longest click: four steps each at the longest pause, and the longest hold.
    expect(4 * stepPauseMs(from([0.999])) + holdMs(from([0.999]))).toBeLessThan(100);
  });

  it("holds for 35 to 65 ms and waits 4 to 7 ms between steps, whatever the constants are called", () => {
    expect([holdMs(from([0])), holdMs(from([0.999]))]).toEqual([35, 65]);
    expect([stepPauseMs(from([0])), stepPauseMs(from([0.999]))]).toEqual([4, 7]);
  });

  it("keeps the way inside the page, a start outside it brought in, and leaves the target as it is", () => {
    const view = { width: 300, height: 200 };
    for (const seed of [0, 0.5, 0.99]) {
      for (const start of [
        { x: 900, y: 700 },
        { x: -50, y: -40 },
        { x: 0, y: 0 },
      ]) {
        const path = pathTo(start, { x: 120, y: 80 }, from([seed]), view);
        for (const point of path.slice(0, -1)) {
          expect(point.x).toBeGreaterThanOrEqual(0);
          expect(point.x).toBeLessThanOrEqual(299);
          expect(point.y).toBeGreaterThanOrEqual(0);
          expect(point.y).toBeLessThanOrEqual(199);
        }
        expect(path.at(-1)).toEqual({ x: 120, y: 80 });
      }
    }
    // Without a size the way is only held off the page's top and left.
    for (const point of pathTo({ x: 2, y: 2 }, { x: 400, y: 4 }, from([0.99]))) {
      expect(point.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("has no way to go for a pointer less than a pixel from the target, and one for a pointer a pixel away", () => {
    expect(pathTo({ x: 10, y: 10 }, { x: 10.5, y: 10 })).toEqual([]);
    expect(pathTo({ x: 10, y: 10 }, { x: 11, y: 10 }).at(-1)).toEqual({ x: 11, y: 10 });
  });
});

describe("a held pointer's way along a drag", () => {
  it("ends exactly on the target after many small whole-pixel steps, never off the line by more than a couple of pixels", () => {
    for (const seed of [0, 0.3, 0.6, 0.99]) {
      const from_ = { x: 30, y: 200 };
      const target = { x: 270, y: 204 };
      const path = dragPath(from_, target, from([seed, 1 - seed]));
      expect(path.length).toBeGreaterThanOrEqual(14);
      expect(path.at(-1)).toEqual(target);
      for (const point of path) {
        expect(Number.isInteger(point.x) && Number.isInteger(point.y)).toBe(true);
        // distance of the point from the straight line between the two ends
        const dx = target.x - from_.x;
        const dy = target.y - from_.y;
        const off = Math.abs(dy * (point.x - from_.x) - dx * (point.y - from_.y)) / Math.hypot(dx, dy);
        expect(off).toBeLessThanOrEqual(3);
      }
    }
  });

  it("is slow at both ends and fast in the middle, and moves forward only", () => {
    const path = dragPath({ x: 10, y: 100 }, { x: 310, y: 100 }, from([0.5]));
    const steps = path.map((point, at) => point.x - (path[at - 1]?.x ?? 10));
    const middle = Math.max(...steps.slice(Math.floor(steps.length / 3), Math.ceil((2 * steps.length) / 3)));
    expect(middle).toBeGreaterThan((steps[0] as number) * 2);
    for (const step of steps) {
      expect(step).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps the points it passes inside the viewport when it is known, and a zero-length drag is the one point", () => {
    const path = dragPath({ x: 5, y: 5 }, { x: 150, y: 10 }, from([0.1, 0.9]), { width: 160, height: 100 });
    for (const point of path) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(159);
    }
    expect(dragPath({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual([{ x: 5, y: 5 }]);
  });

  it("pauses between its points for a hand's few milliseconds", () => {
    for (const kind of ["grab", "point", "release"] as const) {
      for (const seed of [0, 0.5, 0.999]) {
        const wait = dragPauseMs(kind, from([seed]));
        expect(wait).toBeGreaterThanOrEqual(DRAG_PAUSE_MS[kind].least);
        expect(wait).toBeLessThanOrEqual(DRAG_PAUSE_MS[kind].most);
      }
    }
  });
});
