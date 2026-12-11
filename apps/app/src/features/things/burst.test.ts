// The completion celebration's numbers and the stay (./burst.ts, ./todos.ts justDone).
import { describe, expect, test } from "vitest";

import { BURST, BURST_COLORS, bitAt, burstBits, burstPlan, burstSeed } from "./burst";
import { justDone } from "./todos";
import type { Thing, ThingState } from "./types";

describe("the bits", () => {
  test("ten bits, in our colours, the same for the same seed and different for another", () => {
    const a = burstBits(burstSeed("t-aaaaaaaaaa:1"));
    expect(a).toHaveLength(BURST.count);
    expect(a.every((bit) => (BURST_COLORS as readonly string[]).includes(bit.color))).toBe(true);
    expect(burstBits(burstSeed("t-aaaaaaaaaa:1"))).toEqual(a);
    expect(burstBits(burstSeed("t-aaaaaaaaaa:2"))).not.toEqual(a);
  });

  test("every bit goes up and out, within the reach, and none is thrown straight down", () => {
    for (const bit of burstBits(7)) {
      expect(bit.reach).toBeGreaterThanOrEqual(BURST.reachMin);
      expect(bit.reach).toBeLessThanOrEqual(BURST.reachMax);
      expect(Math.sin(bit.angle)).toBeLessThan(0.9);
    }
  });

  test("a bit starts at the box, ends faded, and falls under gravity at the end", () => {
    const [bit] = burstBits(3);
    const start = bitAt(bit, 0);
    expect(start.x).toBeCloseTo(0);
    expect(start.y).toBeCloseTo(0);
    expect(start.alpha).toBe(1);
    expect(bitAt(bit, 1).alpha).toBe(0);
    expect(bitAt(bit, 1).y).toBeCloseTo(Math.sin(bit.angle) * bit.reach + BURST.fall);
    expect(bitAt(bit, 0.4).alpha).toBe(1);
  });
});

describe("the plan", () => {
  test("it all plays in full, and under Reduce Motion is a cross-fade with no stay", () => {
    expect(burstPlan(false)).toMatchObject({ pop: true, confetti: true, stayMs: BURST.stayMs });
    expect(burstPlan(true)).toEqual({ pop: false, confetti: false, stayMs: 0, fadeMs: BURST.calmMs });
  });
});

describe("which rows just got ticked", () => {
  const todo = (id: string, state: ThingState): Thing => ({ id, title: id, state, todo: {} as Thing["todo"] });
  const before = new Map<string, ThingState>([
    ["a", "watching"],
    ["b", "done"],
  ]);

  test("a to-do that was not done and is now is just done", () => {
    expect(justDone(before, [todo("a", "done"), todo("b", "done")])).toEqual(["a"]);
  });

  test("a list's first sight, and a row new to it, is never a tick", () => {
    expect(justDone(new Map(), [todo("a", "done")])).toEqual([]);
    expect(justDone(before, [todo("c", "done")])).toEqual([]);
  });

  test("a run that ends is not a to-do's tick", () => {
    expect(justDone(before, [{ id: "a", title: "a", state: "done" }])).toEqual([]);
  });
});
