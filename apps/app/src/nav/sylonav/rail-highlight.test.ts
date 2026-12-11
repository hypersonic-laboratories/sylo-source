import { describe, expect, test } from "vitest";

import { edgeAtRest, edgeSprings, HIGHLIGHT_GRACE, HIGHLIGHT_QUIET, type Spring, stepEdge } from "./rail-highlight";

// Sylo's springs (design/motion.ts compileSpring: response 0.18 and 0.28 s, ζ 1), written out: the tokens' module needs Reanimated
const spring = (response: number): Spring => {
  const omega = (2 * Math.PI) / response;
  return { stiffness: omega * omega, damping: 2 * omega };
};
const springs = { snap: spring(0.18), settle: spring(0.28) };

/** An edge run to rest from `x` to `to`: how long it took (s) and how far it overshot. */
function run(spring: { stiffness: number; damping: number }, x: number, to: number) {
  let edge = { x, v: 0, to };
  let t = 0;
  let over = 0;
  while (!edgeAtRest(edge) && t < 3) {
    edge = stepEdge(edge, spring, 1 / 60);
    t += 1 / 60;
    over = Math.max(over, Math.sign(to - x) * (edge.x - to));
  }
  return { t, over };
}

describe("the rail's highlight", () => {
  test("its leading edge rides `snap` and its trailing edge `settle`, whichever way it goes", () => {
    const at = { top: 100, bottom: 144 };
    expect(edgeSprings(at, { top: 158, bottom: 202 }, springs.snap, springs.settle)).toEqual({ top: springs.settle, bottom: springs.snap });
    expect(edgeSprings(at, { top: 42, bottom: 86 }, springs.snap, springs.settle)).toEqual({ top: springs.snap, bottom: springs.settle });
  });

  test("both springs land without overshoot, the leading one first: in transit it stretches", () => {
    const lead = run(springs.snap, 0, 58);
    const trail = run(springs.settle, 0, 58);
    expect(lead.over).toBeLessThan(0.1);
    expect(trail.over).toBeLessThan(0.1);
    expect(lead.t).toBeLessThan(trail.t);
    expect(trail.t).toBeLessThan(0.75);
  });

  test("a long frame is stepped in small steps, so it never jumps past its place", () => {
    const edge = stepEdge({ x: 0, v: 0, to: 58 }, springs.snap, 0.2);
    expect(edge.x).toBeLessThanOrEqual(58.1);
  });

  test("goes 200 ms after the pointer leaves, and ignores hover 300 ms after a collapse", () => {
    expect(HIGHLIGHT_GRACE).toBe(200);
    expect(HIGHLIGHT_QUIET).toBe(300);
  });
});
