import { describe, expect, it } from "vitest";
import { RISE_REST, riseSettledAfter } from "./perch-rise.ts";

/** The plush spring as design/motion compiles it (0.5 s, ζ 0.6). */
const PLUSH = { stiffness: 157.9, damping: 15.08, mass: 1 };

/** Step a spring as Reanimated does, frame by frame at 60 fps, from `from` pt away; the distance left after `ms`. */
function stepped(from: number, spring: typeof PLUSH, ms: number): number {
  let x = from;
  let v = 0;
  const dt = 1 / 60;
  for (let t = 0; t < ms / 1000; t += dt) {
    const a = (-spring.stiffness * x - spring.damping * v) / spring.mass;
    v += a * dt;
    x += v * dt;
  }
  return Math.abs(x);
}

describe("the creature's rise", () => {
  it("has settled to within a half point of its place by the time it names, at full frames (so putting it there moves nothing)", () => {
    for (const sink of [96 * 0.7, 60 * 0.7, 160 * 0.12]) {
      const after = riseSettledAfter(sink, PLUSH);
      expect(stepped(sink, PLUSH, after), String(sink)).toBeLessThanOrEqual(RISE_REST);
    }
  });

  it("is under a second for the guide's 96 pt creature, 70% sunk", () => {
    const after = riseSettledAfter(96 * 0.7, PLUSH);
    expect(after).toBeGreaterThan(400);
    expect(after).toBeLessThan(1000);
  });

  it("takes no time when there's nothing to rise (Reduce Motion: it's placed, and only fades)", () => {
    expect(riseSettledAfter(0, PLUSH)).toBe(0);
  });

  it("allows for a spring with no bounce, which closes in more slowly", () => {
    const critical = { stiffness: 157.9, damping: 2 * Math.sqrt(157.9), mass: 1 };
    const over = { stiffness: 157.9, damping: 40, mass: 1 };
    for (const spring of [critical, over]) {
      expect(stepped(60, spring, riseSettledAfter(60, spring))).toBeLessThanOrEqual(RISE_REST);
    }
  });
});
