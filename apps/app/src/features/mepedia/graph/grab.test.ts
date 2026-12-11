import { describe, expect, it } from "vitest";

import { makeFeed } from "./feed";
import { applyLoad, emptyLoad, grabNode, makeSim, moveGrab, releaseGrab, type Sim, snapTarget, step } from "./force";
import { growthOf } from "./growth";
import { dragBy, grabAt, holding, letGo, loadInto, makeState, resize, tick } from "./state";
import { syntheticPages } from "./synthetic";

function loaded(n: number): Sim {
  const sim = makeSim();
  applyLoad(sim, makeFeed().next(growthOf(syntheticPages(n)), { mode: "live", durationMs: 8000, reduced: false }, "k") ?? emptyLoad());
  return sim;
}

function settle(sim: Sim, max = 3000): number {
  let k = 0;
  while (sim.alpha > 0 && k < max) {
    step(sim);
    k++;
  }
  return k;
}

/** The node nearest the middle that is not the centre, and its neighbours. */
function pickedWithNeighbours(sim: Sim): { i: number; near: number[] } {
  let best = 1;
  let deg = 0;
  for (let i = 1; i < sim.active; i++) if (sim.deg[i] > deg) (deg = sim.deg[i]), (best = i);
  const near: number[] = [];
  for (let e = 0; e < sim.m; e++) {
    if (sim.ea[e] === best) near.push(sim.eb[e]);
    else if (sim.eb[e] === best) near.push(sim.ea[e]);
  }
  return { i: best, near: near.filter((j) => j !== 0) };
}

describe("holding a node", () => {
  it("keeps the held node where the hand has it, however long it is held", () => {
    const sim = loaded(120);
    settle(sim);
    const { i } = pickedWithNeighbours(sim);
    expect(grabNode(sim, i, 300, -120)).toBe(true);
    for (let k = 0; k < 200; k++) step(sim);
    expect(sim.x[i]).toBeCloseTo(300, 3);
    expect(sim.y[i]).toBeCloseTo(-120, 3);
    // it stays warm: the layout does not freeze under a hand that holds still
    expect(sim.alpha).toBeGreaterThan(0.2);
  });

  it("drags the nodes it is connected to along on their springs", () => {
    const sim = loaded(120);
    settle(sim);
    const { i, near } = pickedWithNeighbours(sim);
    expect(near.length).toBeGreaterThan(0);
    const before = near.map((j) => Math.hypot(sim.x[j] - 600, sim.y[j] - 0));
    grabNode(sim, i, 600, 0);
    for (let k = 0; k < 400; k++) step(sim);
    const after = near.map((j) => Math.hypot(sim.x[j] - 600, sim.y[j] - 0));
    // the neighbours are much closer to where the node was taken than they were
    const mean = (a: number[]) => a.reduce((p, q) => p + q, 0) / a.length;
    expect(mean(after)).toBeLessThan(mean(before) * 0.6);
  });

  it("lets go: the node is free, the layout settles and stops, and nothing is NaN", () => {
    const sim = loaded(200);
    settle(sim);
    const { i } = pickedWithNeighbours(sim);
    grabNode(sim, i, 250, 250);
    for (let k = 0; k < 60; k++) step(sim);
    releaseGrab(sim, 3, -2);
    expect(sim.grab).toBe(-1);
    const steps = settle(sim);
    expect(sim.alpha).toBe(0);
    expect(steps).toBeLessThan(1500);
    for (let k = 0; k < sim.active; k++) expect(Number.isFinite(sim.x[k]) && Number.isFinite(sim.y[k])).toBe(true);
  });

  it("caps a throw, so a fast release is not a slingshot", () => {
    const sim = loaded(40);
    grabNode(sim, 5, 0, 0);
    releaseGrab(sim, 900, 900);
    expect(Math.hypot(sim.vx[5], sim.vy[5])).toBeLessThanOrEqual(10.001);
  });

  it("sees a snap onto a node it is connected to, and only then", () => {
    const sim = loaded(60);
    settle(sim);
    const { i, near } = pickedWithNeighbours(sim);
    grabNode(sim, i, sim.x[i], sim.y[i]);
    moveGrab(sim, sim.x[near[0]] + sim.r[near[0]] + sim.r[i] + 2, sim.y[near[0]]);
    sim.x[i] = sim.grabX;
    sim.y[i] = sim.grabY;
    expect(snapTarget(sim, 7)).toBe(near[0]);
    sim.x[i] = 9000;
    sim.y[i] = 9000;
    expect(snapTarget(sim, 7)).toBe(-1);
  });

  it("holds the centre too, and it goes back to the origin on release", () => {
    const sim = loaded(60);
    settle(sim);
    grabNode(sim, 0, 80, 80);
    for (let k = 0; k < 5; k++) step(sim);
    expect(sim.x[0]).toBeCloseTo(80, 3);
    releaseGrab(sim);
    step(sim);
    expect(sim.x[0]).toBe(0);
  });
});

describe("holding a node through the state (what a finger does)", () => {
  function stage(n: number) {
    const s = makeState();
    resize(s, 400, 400);
    const load = makeFeed().next(growthOf(syntheticPages(n)), { mode: "live", durationMs: 8000, reduced: false }, "k");
    if (load !== null) loadInto(s, load);
    for (let k = 0; k < 200; k++) tick(s, 1 / 60);
    return s;
  }

  it("takes the node under the finger and none on empty space", () => {
    const s = stage(80);
    const i = (() => {
      let best = 1;
      for (let k = 1; k < s.sim.active; k++) if (s.sim.deg[k] > s.sim.deg[best]) best = k;
      return best;
    })();
    const sx = 200 + s.cam.tx + s.sim.x[i] * s.cam.k;
    const sy = 200 + s.cam.ty + s.sim.y[i] * s.cam.k;
    expect(grabAt(s, sx + 400, sy + 400, 16)).toBe(-1);
    expect(holding(s)).toBe(false);
    expect(grabAt(s, sx, sy, 16)).toBe(i);
    expect(holding(s)).toBe(true);
  });

  it("moves the node by what the finger moved, not the camera, and lets go", () => {
    const s = stage(80);
    let best = 1;
    for (let k = 1; k < s.sim.active; k++) if (s.sim.deg[k] > s.sim.deg[best]) best = k;
    const sx = 200 + s.cam.tx + s.sim.x[best] * s.cam.k;
    const sy = 200 + s.cam.ty + s.sim.y[best] * s.cam.k;
    grabAt(s, sx, sy, 16);
    const cam = { ...s.cam };
    const x0 = s.sim.x[best];
    dragBy(s, 30, 0);
    for (let k = 0; k < 10; k++) tick(s, 1 / 60);
    expect(s.sim.x[best] - x0).toBeCloseTo(30 / cam.k, 2);
    expect(s.cam).toEqual(cam);
    expect(letGo(s)).toBe(true);
    expect(holding(s)).toBe(false);
  });
});
