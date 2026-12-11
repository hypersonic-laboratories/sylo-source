// The physics: shell pieces fall, bounce lower each time, come to rest on their floor and fade; the egg lands with a small bounce; the
// creature's pop overshoots and settles; and the whole hatch plays its beats in order and ends.
import { describe, expect, it } from "vitest";

import { bloomAt, creatureAt, DIP, JUMP } from "./choreo";
import { eggGeo } from "./geometry";
import { LIFETIME, type Piece, SETTLE_V, springAt, stepFall, stepPiece } from "./physics";
import { createSim, EV, HATCH, hatchNow, stepSim } from "./sim";

function piece(over: Partial<Piece> = {}): Piece {
  return { k: 1, x: 0, y: -100, vx: 120, vy: -300, a: 0, va: 4, floor: 0, rest: -1, born: 0, alpha: 1, sz: 20, sd: 0, ...over };
}

describe("a falling piece", () => {
  it("never goes through its floor, bounces lower each time, comes to rest and fades", () => {
    const p = piece();
    const peaks: number[] = [];
    let wasRising = true;
    let t = 0;
    const dt = 1 / 120;
    for (; t < 6; t += dt) {
      const rising = p.vy < 0;
      if (wasRising && !rising) peaks.push(p.y);
      wasRising = rising;
      stepPiece(p, dt, t);
      expect(p.y).toBeLessThanOrEqual(p.floor + 1e-9);
      if (p.alpha <= 0) break;
    }
    expect(p.rest).toBeGreaterThan(0);
    expect(p.alpha).toBe(0);
    expect(t).toBeLessThan(LIFETIME + 0.1);
    // each bounce peaks lower (closer to the floor) than the last
    for (let i = 1; i < peaks.length; i++) expect(peaks[i]).toBeGreaterThan(peaks[i - 1]);
    expect(peaks.length).toBeGreaterThanOrEqual(2);
  });

  it("at rest, it stops spinning and slides to a stop", () => {
    const p = piece({ y: 0, vy: 10, floor: 0 });
    stepPiece(p, 1 / 120, 1);
    expect(p.rest).toBe(1);
    expect(p.va).toBe(0);
    const x0 = p.x;
    for (let i = 0; i < 240; i++) stepPiece(p, 1 / 120, 1 + i / 120);
    const x1 = p.x;
    stepPiece(p, 1 / 120, 3.1);
    expect(Math.abs(p.x - x1)).toBeLessThan(0.01);
    expect(x1).toBeGreaterThanOrEqual(x0);
  });

  it("is gone after its lifetime even if it never rests (flung off the screen)", () => {
    const p = piece({ floor: 1e9 });
    for (let t = 0; t < LIFETIME + 0.2; t += 1 / 60) stepPiece(p, 1 / 60, t);
    expect(p.alpha).toBe(0);
  });
});

describe("the egg's fall", () => {
  it("lands, bounces once a little, and stays", () => {
    const b = { y: -600, vy: 0, air: true };
    const hits: number[] = [];
    for (let i = 0; i < 400 && b.air; i++) {
      const hit = stepFall(b, 1 / 120);
      if (hit > 0) hits.push(hit);
    }
    expect(b.air).toBe(false);
    expect(b.y).toBe(0);
    expect(hits[0]).toBeGreaterThan(1500);
    // the bounce is small: the second hit is a fraction of the first, and it settles within a few
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.length).toBeLessThanOrEqual(4);
    expect(hits[1]).toBeLessThan(hits[0] * 0.3);
    expect(hits[hits.length - 1]).toBeLessThanOrEqual(SETTLE_V);
  });
});

describe("the creature's pop", () => {
  it("crouches first, hops up out of the shell, lands with a squash, overshoots its size and settles", () => {
    const H = 150;
    const at = (ms: number) => creatureAt(HATCH.full.antic + ms / 1000, "full", H);
    expect(creatureAt(0, "full", H).opacity).toBe(0);
    // the crouch: lower, wider and shorter than where it started
    expect(at(80).y).toBeGreaterThan(at(1).y);
    expect(at(80).sx).toBeGreaterThan(at(80).sy);
    // the hop: well above where it stood, then back down to it
    let top = 0;
    for (let ms = 90; ms < 600; ms += 5) top = Math.min(top, at(ms).y);
    expect(top).toBeLessThan(-0.2 * H);
    // touching down: squashed (wider than tall) just after it lands
    const land = (DIP + JUMP.time) * 1000;
    expect(at(land + 5).y).toBe(0);
    expect(at(land + 5).sx).toBeGreaterThan(at(land + 5).sy);
    let peak = 0;
    for (let ms = 100; ms < 900; ms += 5) peak = Math.max(peak, (at(ms).sx + at(ms).sy) / 2);
    expect(peak).toBeGreaterThan(1.03); // overshoot
    expect(peak).toBeLessThan(1.25); // but never cartoonishly
    const end = at(2500);
    expect(end.opacity).toBe(1);
    expect(end.y).toBeCloseTo(0, 1);
    expect(end.sx).toBeCloseTo(1, 2);
    expect(end.sy).toBeCloseTo(1, 2);
  });

  it("stretches on the way up and never distorts the art by more than an eighth", () => {
    const H = 150;
    let stretched = false;
    for (let ms = 0; ms < 1500; ms += 4) {
      const p = creatureAt(HATCH.full.antic + ms / 1000, "full", H);
      if (p.sy / p.sx > 1.08) stretched = true;
      expect(Math.abs(p.sy / p.sx - 1)).toBeLessThan(0.25);
    }
    expect(stretched).toBe(true);
  });

  it("in the calm twin only fades in", () => {
    for (let ms = 0; ms < 1000; ms += 50) {
      const p = creatureAt(ms / 1000, "calm", 150);
      expect([p.y, p.sx, p.sy]).toEqual([0, 1, 1]);
    }
    expect(creatureAt(1, "calm", 150).opacity).toBe(1);
  });

  it("springAt is a damped spring's step response: starts at rest, overshoots by the textbook amount, ends at 1", () => {
    expect(springAt(0, 0.4, 0.6)).toBe(0);
    // starts at rest: after a millisecond it has barely moved
    expect(springAt(0.001, 0.44, 0.58)).toBeLessThan(0.001);
    // the overshoot of an underdamped spring is exp(-ζπ / √(1 − ζ²))
    let peak = 0;
    for (let t = 0; t < 2; t += 0.001) peak = Math.max(peak, springAt(t, 0.44, 0.58));
    expect(peak).toBeCloseTo(1 + Math.exp((-0.58 * Math.PI) / Math.sqrt(1 - 0.58 * 0.58)), 3);
    expect(springAt(5, 0.4, 0.6)).toBeCloseTo(1, 5);
    expect(springAt(5, 0.4, 1)).toBeCloseTo(1, 5);
  });

  it("the bloom flares, then leaves a faint halo", () => {
    let peak = 0;
    for (let ms = 0; ms < 600; ms += 10) peak = Math.max(peak, bloomAt(ms / 1000, "full").alpha);
    expect(peak).toBeGreaterThan(0.45);
    expect(bloomAt(3, "full").alpha).toBeCloseTo(0.12, 2);
  });
});

describe("the whole hatch", () => {
  it("plays land, break, out and hello in order, and every piece rests and goes", () => {
    const geo = eggGeo(42);
    const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
    const s = createSim({ twin: "full", seed: 42, drop: 640 });
    const seen: number[] = [];
    const step = () => {
      stepSim(s, 1 / 60, meta);
      for (let i = 0; i < s.ev.length; i += 2) seen.push(s.ev[i]);
      s.ev.length = 0;
    };
    for (let i = 0; i < 120; i++) step();
    expect(seen).toEqual([EV.land]);
    hatchNow(s);
    for (let i = 0; i < 60 * 6; i++) step();
    expect(seen).toEqual([EV.land, EV.break, EV.emerge, EV.greet, EV.settled]);
    expect(s.pieces.length).toBe(0);
  });

  it("on the phones the words wait for the pieces to begin to fade, never before 0.9 s", () => {
    const geo = eggGeo(42);
    const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
    const s = createSim({ twin: "full", seed: 42, drop: 640, greetWhenClear: true });
    for (let i = 0; i < 120; i++) stepSim(s, 1 / 60, meta);
    hatchNow(s);
    let at = -1;
    for (let i = 0; i < 60 * 6 && at < 0; i++) {
      stepSim(s, 1 / 60, meta);
      if (s.greeted) at = s.t - s.hatchAt;
    }
    expect(at).toBeGreaterThan(0.9);
    expect(s.pieces.every((p) => p.alpha < 1)).toBe(true);
  });

  it("a piece that reaches the screen's edge is already going, never left lying half out of sight", () => {
    const geo = eggGeo(42);
    const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
    const s = createSim({ twin: "full", seed: 42, drop: 640, bound: 60 });
    for (let i = 0; i < 120; i++) stepSim(s, 1 / 60, meta);
    hatchNow(s);
    for (let i = 0; i < 90; i++) {
      stepSim(s, 1 / 60, meta);
      for (const p of s.pieces) if (Math.abs(p.x) > 60 - 12 + 4) expect(p.alpha).toBeLessThan(1);
    }
  });

  it("a long frame never flings the shell through the floor", () => {
    const geo = eggGeo(42);
    const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
    const s = createSim({ twin: "full", seed: 42, drop: 640 });
    for (let i = 0; i < 120; i++) stepSim(s, 1 / 60, meta);
    hatchNow(s);
    for (let i = 0; i < 20; i++) stepSim(s, 1 / 60, meta);
    const before = s.t;
    stepSim(s, 2, meta); // a two-second hitch
    // it moves on by one short step, not two seconds at once (nothing jumps), and nothing is below its floor
    expect(s.t - before).toBeLessThanOrEqual(1 / 20 + 1e-9);
    for (const p of s.pieces) expect(p.y).toBeLessThanOrEqual(p.floor + 1e-9);
  });
});
