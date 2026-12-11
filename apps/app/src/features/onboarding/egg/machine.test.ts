// The crack stage machine: taps and holding become stages and then the hatch, they mix without undoing each other, and Reduce Motion
// picks the calm twin with its three stages.
import { describe, expect, it } from "vitest";

import { afterHold, afterTap, HOLD_AFTER, HOLD_MS, hapticFor, hatched, STAGE_HAPTICS, stageOf, stagesOf, TWINS, twinFor } from "./machine";
import { click, createSim, hatchNow, STRAY, stepSim, tap, touchCancel, touchDown, touchMove, touchUp } from "./sim";

describe("taps", () => {
  it("five taps hatch the full egg, each one a new stage", () => {
    let d = 0;
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      d = afterTap(d, "full");
      seen.push(stageOf(d, "full"));
      expect(hatched(d)).toBe(false);
    }
    expect(seen).toEqual([1, 2, 3, 4]);
    d = afterTap(d, "full");
    expect(hatched(d)).toBe(true);
  });

  it("the calm twin hatches on the fourth tap, after three cracked stages", () => {
    let d = 0;
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      d = afterTap(d, "calm");
      seen.push(stageOf(d, "calm"));
    }
    expect(seen).toEqual([1, 2, 3]);
    expect(hatched(d)).toBe(false);
    expect(hatched(afterTap(d, "calm"))).toBe(true);
  });

  it("a tap after some holding still shows a new crack (it moves to the next stage's mark)", () => {
    const held = afterHold(0, HOLD_MS * 0.3); // stage 1 of the full egg, part way to 2
    expect(stageOf(held, "full")).toBe(1);
    expect(stageOf(afterTap(held, "full"), "full")).toBe(2);
  });
});

describe("holding", () => {
  it("about 1.5 s of holding hatches it, from nothing", () => {
    expect(hatched(afterHold(0, HOLD_MS - 20))).toBe(false);
    expect(hatched(afterHold(0, HOLD_MS))).toBe(true);
    expect(HOLD_MS).toBeGreaterThanOrEqual(1200);
    expect(HOLD_MS).toBeLessThanOrEqual(1800);
  });

  it("never goes backwards, and a negative time adds nothing", () => {
    expect(afterHold(0.4, -100)).toBe(0.4);
    expect(afterHold(0.4, 0)).toBe(0.4);
  });

  it("letting go early keeps the cracks made, and the next hold carries on from there", () => {
    const s = createSim({ twin: "full", seed: 3, drop: 0 });
    s.landed = true;
    touchDown(s, 10, -80);
    for (let i = 0; i < 90; i++) stepSim(s, 1 / 120, []); // 0.75 s
    const kept = s.stage;
    const cracks = s.cracks.length;
    touchUp(s);
    expect(kept).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 120; i++) stepSim(s, 1 / 120, []); // a second, untouched
    expect(s.stage).toBe(kept);
    expect(s.cracks.length).toBe(cracks);
    expect(s.trem).toBeLessThan(0.05); // the tremble relaxed
    touchDown(s, -10, -60);
    for (let i = 0; i < 100; i++) stepSim(s, 1 / 120, []);
    expect(s.hatchAt).toBeGreaterThan(0); // 0.75 s + ~0.83 s ≥ 1.5 s
  });

  it("a hold spreads its crack: each new stage runs on from the tip of the last", () => {
    const s = createSim({ twin: "full", seed: 11, drop: 0 });
    s.landed = true;
    touchDown(s, 20, -90);
    for (let i = 0; i < 150; i++) stepSim(s, 1 / 120, []); // 1.25 s: four stages
    expect(s.cracks.length).toBeGreaterThanOrEqual(3);
    for (let k = 1; k < s.cracks.length; k++) {
      const prev = s.cracks[k - 1].lines[0];
      const start = s.cracks[k].lines[0];
      expect(Math.hypot(start[0] - prev[prev.length - 2], start[1] - prev[prev.length - 1])).toBeLessThan(6);
    }
  });

  it("a short touch is a tap, not a hold; a long one is a hold, not a tap", () => {
    const s = createSim({ twin: "full", seed: 3, drop: 0 });
    s.landed = true;
    touchDown(s, 0, -80);
    for (let i = 0; i < Math.floor((HOLD_AFTER / 1000) * 120) - 4; i++) stepSim(s, 1 / 120, []);
    expect(s.holding).toBe(false);
    touchUp(s);
    expect(s.stage).toBe(1); // the tap's stage
    touchDown(s, 0, -80);
    for (let i = 0; i < 40; i++) stepSim(s, 1 / 120, []);
    expect(s.holding).toBe(true);
    const before = s.damage;
    touchUp(s);
    expect(s.damage).toBe(before); // lifting a hold adds no tap
  });

  it("a quick slide off the egg is not a tap; a hold that drifts off keeps holding", () => {
    const s = createSim({ twin: "full", seed: 3, drop: 0 });
    s.landed = true;
    touchDown(s, 0, -80);
    touchMove(s, s.W / 2 + STRAY + 10, -80);
    touchUp(s);
    expect(s.stage).toBe(0);
    // a little wander is still a tap
    touchDown(s, 0, -80);
    touchMove(s, s.W / 2 + 20, -40);
    touchUp(s);
    expect(s.stage).toBe(1);
    // holding, then drifting far: the hold carries on
    touchDown(s, 0, -80);
    for (let i = 0; i < 40; i++) stepSim(s, 1 / 120, []);
    touchMove(s, 400, -80);
    const held = s.damage;
    for (let i = 0; i < 20; i++) stepSim(s, 1 / 120, []);
    expect(s.holding).toBe(true);
    expect(s.damage).toBeGreaterThan(held);
  });

  it("a cancelled touch (the app to the background, the window losing focus) is never a tap and lets a hold go, keeping its cracks", () => {
    const s = createSim({ twin: "full", seed: 3, drop: 0 });
    s.landed = true;
    touchDown(s, 0, -80);
    touchCancel(s);
    touchUp(s);
    expect(s.stage).toBe(0);
    touchDown(s, 0, -80);
    for (let i = 0; i < 60; i++) stepSim(s, 1 / 120, []);
    const kept = s.stage;
    touchCancel(s);
    expect(s.down).toBe(false);
    expect(s.holding).toBe(false);
    // nothing carries on by itself: a long while later, no further than it was
    for (let i = 0; i < 600; i++) stepSim(s, 1 / 120, []);
    expect(s.stage).toBe(kept);
    expect(s.hatchAt).toBe(-1);
  });

  it("taps and a hold mix: each adds, neither undoes", () => {
    const s = createSim({ twin: "full", seed: 9, drop: 0 });
    s.landed = true;
    tap(s, 0, -90);
    tap(s, 10, -60);
    const after = s.damage;
    touchDown(s, 0, -80);
    for (let i = 0; i < 40; i++) stepSim(s, 1 / 120, []);
    touchUp(s);
    expect(s.damage).toBeGreaterThan(after);
    tap(s, 0, -90);
    expect(s.stage).toBeGreaterThanOrEqual(3);
  });
});

describe("the hatch", () => {
  it("can't be touched while it falls, and ignores touches once it hatches", () => {
    const s = createSim({ twin: "full", seed: 1, drop: 500 });
    tap(s, 0, -80);
    expect(s.damage).toBe(0);
    hatchNow(s); // the Hatch button lands it first
    expect(s.landed).toBe(true);
    expect(s.hatchAt).toBe(s.t);
    const d = s.damage;
    const before = { sq: s.sq.v, rot: s.rot.v, touched: s.lastTouch, cracks: s.cracks.length, pieces: s.pieces.length };
    tap(s, 30, -80);
    expect(s.damage).toBe(d);
    // a tap on the breaking egg doesn't knock it, crack it, chip it or count as a touch
    expect({ sq: s.sq.v, rot: s.rot.v, touched: s.lastTouch, cracks: s.cracks.length, pieces: s.pieces.length }).toEqual(before);
  });
});

describe("its life while it waits", () => {
  it("trembles while held, harder as the cracks spread, and relaxes when let go", () => {
    const s = createSim({ twin: "full", seed: 3, drop: 0 });
    s.landed = true;
    touchDown(s, 0, -80);
    for (let i = 0; i < 60; i++) stepSim(s, 1 / 120, []);
    expect(s.trem).toBeGreaterThan(0.6);
    touchUp(s);
    for (let i = 0; i < 120; i++) stepSim(s, 1 / 120, []);
    expect(s.trem).toBeLessThan(0.05);
  });

  it("its idle beats never fall on a beat: the gaps between them vary, within 2.1 to 4.8 s", () => {
    const s = createSim({ twin: "full", seed: 8, drop: 600 });
    const gaps: number[] = [];
    let last = s.nextIdle;
    for (let i = 0; i < 60 * 120; i++) {
      stepSim(s, 1 / 120, []);
      s.lastTouch = s.t; // keep the hint away: plain idle life
      if (s.nextIdle !== last) {
        if (last < 1e8) gaps.push(s.nextIdle - last);
        last = s.nextIdle;
      }
    }
    expect(gaps.length).toBeGreaterThan(8);
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(2.1 - 0.01);
      expect(g).toBeLessThanOrEqual(4.8 + 0.01);
    }
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(1);
  });
});

describe("haptics", () => {
  it("strengthen with every stage, the last always the strongest", () => {
    for (const twin of ["full", "calm"] as const) {
      const n = stagesOf(twin);
      const order = Array.from({ length: n }, (_, i) => STAGE_HAPTICS.indexOf(hapticFor(i + 1, n)));
      for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
      expect(hapticFor(n, n)).toBe("heavy");
    }
  });
});

describe("Reduce Motion", () => {
  it("picks the calm twin, which falls, rocks, tumbles and trembles not at all", () => {
    expect(twinFor(true)).toBe("calm");
    expect(twinFor(false)).toBe("full");
    expect(TWINS.calm).toMatchObject({ fall: false, idle: false, tumble: false, tremble: false });
    expect(stagesOf("calm")).toBe(3);
  });

  it("the calm egg is simply there (no drop), never moves, and breaks into no pieces", () => {
    const s = createSim({ twin: "calm", seed: 5, drop: 600 });
    expect(s.landed).toBe(true);
    expect(s.y).toBe(0);
    for (let i = 0; i < 6 * 60; i++) stepSim(s, 1 / 60, [{ cx: 0, cy: -100, r: 30 }]);
    expect(s.y).toBe(0);
    expect(s.rot.x).toBe(0);
    expect(s.sq.x).toBe(0);
    tap(s, 0, -80);
    tap(s, 0, -80);
    tap(s, 0, -80);
    tap(s, 0, -80);
    for (let i = 0; i < 60; i++) stepSim(s, 1 / 60, [{ cx: 0, cy: -100, r: 30 }]);
    expect(s.broke).toBe(true);
    expect(s.pieces.length).toBe(0);
    expect(s.emerged && s.greeted).toBe(true);
  });
});

describe("a click on the egg's button (the web)", () => {
  it("a screen reader's click (alone) is a tap, each one; the click a pointer or key makes as it lifts is not a second", () => {
    const s = createSim({ twin: "full", seed: 3, drop: 0 });
    s.landed = true;
    click(s);
    expect(s.stage).toBe(1);
    click(s);
    expect(s.stage).toBe(2);
    // a mouse: down, up (the tap), then its click
    touchDown(s, 0, -80);
    touchUp(s);
    expect(s.stage).toBe(3);
    click(s);
    expect(s.stage).toBe(3);
    // Enter on a button clicks while the key is still down
    for (let i = 0; i < 60; i++) stepSim(s, 1 / 120, []);
    touchDown(s, 0, -80);
    click(s);
    expect(s.stage).toBe(3);
  });
});
