// The egg the walk shows (sim.ts `arrived`): there from the first frame, standing, with its one hint, and no fall or landing to wait for.
import { describe, expect, it } from "vitest";

import { eggGeo } from "./geometry";
import { createSim, EV, frameTick, HINT_AFTER, hintReading, type Sim, stepSim, touchDown, touchUp } from "./sim";
import { hintWords } from "./words";

const geo = eggGeo(5);
const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
const FRAME = 1 / 60;

function run(s: Sim, seconds: number) {
  for (let i = 0; i < Math.round(seconds / FRAME); i++) frameTick(s, FRAME, meta);
}

describe.each(["full", "calm"] as const)("an egg that has arrived (%s twin)", (twin) => {
  it("stands on the ground with its hint showing on the first frame: nothing falls, no landing is told, nothing to wait for", () => {
    const s = createSim({ twin, seed: 5, drop: 600, arrived: true });
    expect(s.landed).toBe(true);
    expect(s.y).toBe(0);
    expect(hintReading(s).opacity).toBe(1);
    stepSim(s, FRAME, meta);
    expect(s.y).toBeCloseTo(0, 5);
    expect(s.hint).toBeGreaterThan(0.99);
    run(s, 3);
    // no `land` event, so no haptic as the screen opens
    expect(s.ev.filter((_, i) => i % 2 === 0)).not.toContain(EV.land);
    expect(s.hint).toBeGreaterThan(0.99);
  });

  it("has one hint, which a touch hides and which comes back after a still while", () => {
    const s = createSim({ twin, seed: 5, drop: 600, arrived: true });
    run(s, 1);
    touchDown(s, 0, -80);
    run(s, 0.5);
    expect(s.hint).toBeLessThan(0.5);
    touchUp(s);
    s.damage = 0;
    run(s, HINT_AFTER + 2);
    expect(s.hint).toBeGreaterThan(0.95);
  });
});

describe("the hint", () => {
  it("says Hold me, only that", () => {
    expect(hintWords()).toBe("Hold me");
  });
});
