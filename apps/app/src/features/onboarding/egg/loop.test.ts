// The frame loop's pace (sim.ts cadence and frameTick): every frame while anything moves, a breath's few steps a second while the egg only
// breathes, a handful while nothing moves at all, and none once it has hatched and settled; and the clock stays true however it's paced.
import { describe, expect, it } from "vitest";

import { eggGeo } from "./geometry";
import { BREATH_STEP, cadence, createSim, frameTick, HINT_AFTER, hatchNow, type Sim, tap, touchDown, WAIT_STEP } from "./sim";

const geo = eggGeo(5);
const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
const FRAME = 1 / 60;

/** Run frames until `done` (at most a minute of them: a broken pace must fail, not hang); whether it got there. */
function until(s: Sim, done: () => boolean): boolean {
  for (let i = 0; i < 3600; i++) {
    if (done()) return true;
    frameTick(s, FRAME, meta);
  }
  return done();
}

/** Run `seconds` of display frames; how many of them stepped the sim. */
function frames(s: Sim, seconds: number, onFrame?: (stepped: boolean) => void): number {
  let steps = 0;
  for (let i = 0; i < Math.round(seconds / FRAME); i++) {
    const stepped = frameTick(s, FRAME, meta);
    if (stepped) steps++;
    onFrame?.(stepped);
  }
  return steps;
}

describe("the frame loop's pace", () => {
  it("steps every frame while the egg falls and lands", () => {
    const s = createSim({ twin: "full", seed: 5, drop: 600 });
    expect(frames(s, 1)).toBe(60);
    expect(s.landed).toBe(true);
  });

  it("the full egg waiting steps less than every frame (it's alive: it rocks most of the time), at a breath's pace when only breathing", () => {
    const s = createSim({ twin: "full", seed: 5, drop: 600 });
    frames(s, 2);
    const steps = frames(s, 60);
    // about 50 of 60 frames a second (seeds 5, 77, 1234 measured 49 to 51)
    expect(steps).toBeLessThan(60 * 60 * 0.9);
    // quiet moments exist, and in them it waits a breath's step between steps
    let quiet = 0;
    for (let i = 0; i < 600; i++) {
      if (cadence(s) === BREATH_STEP) quiet++;
      frameTick(s, FRAME, meta);
    }
    expect(quiet).toBeGreaterThan(0);
  });

  it("the calm egg waiting (nothing moves) steps a few times a second, and its hint still arrives on time and fades in smoothly", () => {
    const s = createSim({ twin: "calm", seed: 5, drop: 600 });
    frames(s, 0.5);
    const steps = frames(s, 3);
    expect(steps).toBeLessThanOrEqual(3 / WAIT_STEP + 1);
    // the hint: due 4 s after the last touch; it starts within a frame of that, and grows a little each frame
    let last = s.hint;
    let biggest = 0;
    let startedAt = -1;
    frames(s, 2, () => {
      if (startedAt < 0 && s.hint > 0) startedAt = s.t;
      biggest = Math.max(biggest, s.hint - last);
      last = s.hint;
    });
    expect(startedAt).toBeGreaterThan(HINT_AFTER - 1e-6);
    expect(startedAt).toBeLessThan(HINT_AFTER + FRAME * 2);
    expect(biggest).toBeLessThan(0.08);
    expect(s.hint).toBeGreaterThan(0.95);
  });

  it("a touch wakes it on the next frame, and every frame while the finger is down", () => {
    const s = createSim({ twin: "calm", seed: 5, drop: 600 });
    frames(s, 1);
    expect(cadence(s)).toBeGreaterThan(0);
    // just after a waiting step: the longest wait ahead
    let stepped = false;
    for (let i = 0; i < 60 && !stepped; i++) stepped = frameTick(s, FRAME, meta);
    expect(stepped).toBe(true);
    touchDown(s, 0, -80);
    for (let i = 0; i < 10; i++) expect(frameTick(s, FRAME, meta)).toBe(true);
    const t = createSim({ twin: "full", seed: 5, drop: 600 });
    frames(t, 2);
    expect(until(t, () => cadence(t) > 0)).toBe(true);
    tap(t, 0, -80);
    expect(cadence(t)).toBe(0);
    expect(frameTick(t, FRAME, meta)).toBe(true);
  });

  it("never steps over the moment the hint is due, whatever the phase of its waiting steps", () => {
    for (let k = 0; k < 12; k++) {
      const s = createSim({ twin: "calm", seed: 5, drop: 600 });
      // the waiting steps keep the phase they start with; move when the hint is due against it
      s.lastTouch = -k * 0.021;
      frames(s, 0.3);
      let first = -1;
      frames(s, 5, () => {
        if (first < 0 && s.hint > 0) first = s.hint;
      });
      expect(first, `phase ${k}`).toBeGreaterThan(0);
      expect(first, `phase ${k}`).toBeLessThan(0.08);
    }
  });

  it("a calm crack cross-fades in over several frames, not in one waiting step", () => {
    const s = createSim({ twin: "calm", seed: 5, drop: 600 });
    frames(s, 1);
    tap(s, 0, -80);
    const born = s.cracks[0].born;
    let stepsWhileFading = 0;
    frames(s, 0.4, (stepped) => {
      if (stepped && s.t - born < 0.2) stepsWhileFading++;
    });
    expect(stepsWhileFading).toBeGreaterThanOrEqual(8);
  });

  it("a rocking egg is moving: every frame until its swing is too small to see", () => {
    const s = createSim({ twin: "full", seed: 5, drop: 600 });
    frames(s, 2);
    s.lastTouch = s.t;
    s.nextIdle = s.t + 100;
    expect(until(s, () => cadence(s) > 0)).toBe(true);
    s.rot.v += 60;
    expect(cadence(s)).toBe(0);
    s.rot.v = 0;
    s.sq.v += 1;
    expect(cadence(s)).toBe(0);
  });

  it("stops fully once it has hatched and everything has settled", () => {
    for (const twin of ["full", "calm"] as const) {
      const s = createSim({ twin, seed: 5, drop: 600 });
      frames(s, 2);
      hatchNow(s);
      frames(s, 4);
      expect(s.settled).toBe(true);
      expect(cadence(s)).toBe(Infinity);
      const n = s.n;
      expect(frames(s, 30)).toBe(0);
      expect(s.n).toBe(n);
    }
  });

  it("keeps true time however it's paced", () => {
    for (const twin of ["full", "calm"] as const) {
      const s = createSim({ twin, seed: 5, drop: 600 });
      frames(s, 20);
      expect(s.t).toBeGreaterThan(20 - WAIT_STEP - 1e-6);
      expect(s.t).toBeLessThanOrEqual(20 + 1e-6);
    }
  });

  it("a long pause still moves a moving egg by one short step", () => {
    const s = createSim({ twin: "full", seed: 5, drop: 600 });
    frames(s, 0.4); // in the air
    const t = s.t;
    frameTick(s, 2, meta);
    expect(s.t - t).toBeLessThanOrEqual(1 / 20 + 1e-9);
  });
});
