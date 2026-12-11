import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { makeFeed } from "./feed";
import { ALPHA_MIN, activate, advance, applyLoad, emptyLoad, extent, LINK, makeSim, nearest, rms, type Sim, settleSlice, step } from "./force";
import { growthOf } from "./growth";
import { syntheticPages } from "./synthetic";

function loaded(n: number, mode: "live" | "playback" = "live", reduced = false): Sim {
  const load = makeFeed().next(growthOf(syntheticPages(n)), { mode, durationMs: 8000, reduced }, "k");
  const sim = makeSim();
  applyLoad(sim, load ?? emptyLoad());
  return sim;
}

function settle(sim: Sim, max = 2000): number {
  let k = 0;
  while (sim.alpha > 0 && k < max) {
    step(sim);
    k++;
  }
  return k;
}

function finite(sim: Sim): boolean {
  for (let i = 0; i < sim.active; i++) if (!Number.isFinite(sim.x[i]) || !Number.isFinite(sim.y[i]) || !Number.isFinite(sim.vx[i])) return false;
  return true;
}

describe("the layout", () => {
  it("is the same every time for the same pages", () => {
    const a = loaded(120);
    const b = loaded(120);
    settle(a);
    settle(b);
    expect(Array.from(a.x.slice(0, 121))).toEqual(Array.from(b.x.slice(0, 121)));
    expect(Array.from(a.y.slice(0, 121))).toEqual(Array.from(b.y.slice(0, 121)));
  });

  it("keeps the centre at the origin", () => {
    const sim = loaded(80);
    settle(sim);
    expect(sim.pin).toBe(true);
    expect(sim.x[0]).toBe(0);
    expect(sim.y[0]).toBe(0);
  });

  it("never makes a NaN, even for pages on top of each other", () => {
    const sim = loaded(200);
    // stack the first fifty on one point
    for (let i = 1; i < 50; i++) {
      sim.x[i] = 5;
      sim.y[i] = 5;
    }
    for (let k = 0; k < 400; k++) step(sim);
    expect(finite(sim)).toBe(true);
  });

  it("moves no page more than a bounded step", () => {
    const sim = loaded(150);
    let worst = 0;
    for (let k = 0; k < 300; k++) {
      const x = Float32Array.from(sim.x.slice(0, sim.active));
      const y = Float32Array.from(sim.y.slice(0, sim.active));
      step(sim);
      for (let i = 0; i < sim.active; i++) worst = Math.max(worst, Math.hypot(sim.x[i] - x[i], sim.y[i] - y[i]));
    }
    expect(worst).toBeLessThanOrEqual(14.01);
  });

  it("cools to rest, and stops stepping there", () => {
    const sim = loaded(100);
    const steps = settle(sim);
    expect(steps).toBeLessThan(600);
    expect(sim.alpha).toBe(0);
    const x = sim.x[3];
    expect(advance(sim, 1 / 60)).toBe(false);
    expect(sim.x[3]).toBe(x);
    expect(ALPHA_MIN).toBeGreaterThan(0);
  });

  it("settles into a graph, not a ball or a line: connected pages near their length, none stacked", () => {
    const sim = loaded(300);
    settle(sim);
    let sum = 0;
    for (let e = 0; e < sim.m; e++) sum += Math.hypot(sim.x[sim.ea[e]] - sim.x[sim.eb[e]], sim.y[sim.ea[e]] - sim.y[sim.eb[e]]);
    expect(sum / sim.m).toBeGreaterThan(LINK * 0.7);
    expect(sum / sim.m).toBeLessThan(LINK * 3);
    let min = 1e9;
    for (let i = 0; i < sim.active; i++) for (let j = i + 1; j < sim.active; j++) min = Math.min(min, Math.hypot(sim.x[i] - sim.x[j], sim.y[i] - sim.y[j]));
    expect(min).toBeGreaterThan(5);
    // the graph's width grows with its size, not with the square of it
    expect(rms(sim)).toBeLessThan(LINK * 12);
  });

  it("is bounded for a thousand pages", () => {
    const sim = loaded(1000);
    settle(sim);
    expect(finite(sim)).toBe(true);
    expect(rms(sim)).toBeLessThan(LINK * 22);
  });
});

describe("births", () => {
  it("puts a new page next to a page it is connected to", () => {
    const sim = loaded(60);
    settle(sim);
    const g = growthOf(syntheticPages(61));
    const feed = makeFeed();
    feed.next(growthOf(syntheticPages(60)), { mode: "live", durationMs: 1, reduced: false }, "k");
    // a new page, linked to page 7
    const at = sim.n;
    const load = emptyLoad();
    load.nodes.push(1, 0.5, -1, 0);
    load.edges.push(7, at);
    applyLoad(sim, load);
    expect(sim.active).toBe(at);
    advance(sim, 0.05);
    expect(sim.active).toBe(at + 1);
    expect(Math.hypot(sim.x[at] - sim.x[7], sim.y[at] - sim.y[7])).toBeLessThan(LINK * 1.5);
    expect(g.nodes.length).toBeGreaterThan(0);
  });

  it("warms the layout a little for a birth, and is at rest again after", () => {
    const sim = loaded(60);
    settle(sim);
    expect(sim.alpha).toBe(0);
    const load = emptyLoad();
    load.nodes.push(1, 0.5, -1, 0);
    load.edges.push(7, sim.n);
    applyLoad(sim, load);
    advance(sim, 0.05);
    expect(sim.alpha).toBeGreaterThan(0.1);
    expect(sim.alpha).toBeLessThan(0.3);
    settle(sim);
    expect(sim.alpha).toBe(0);
  });

  it("lets a burst come in over a moment, a few a frame", () => {
    const sim = loaded(20);
    settle(sim);
    const base = sim.n;
    const load = emptyLoad();
    for (let i = 0; i < 100; i++) load.nodes.push(1, 0.4, -1, 0);
    applyLoad(sim, load);
    expect(sim.active).toBe(base);
    advance(sim, 1 / 60);
    expect(sim.active).toBeLessThan(base + 10);
    let frames = 0;
    while (sim.active < sim.n && frames < 1200) {
      advance(sim, 1 / 60);
      frames++;
    }
    expect(sim.active).toBe(sim.n);
    expect(frames).toBeGreaterThan(20);
    expect(frames).toBeLessThan(400);
  });

  it("puts a page with no neighbour at the edge of the graph, not on top of one", () => {
    const sim = loaded(80);
    settle(sim);
    const load = emptyLoad();
    load.nodes.push(2, 0.3, 0, 0);
    applyLoad(sim, load);
    advance(sim, 0.01);
    const i = sim.n - 1;
    expect(Math.hypot(sim.x[i], sim.y[i])).toBeGreaterThan(rms(sim) * 0.9);
  });

  it("grows its arrays as pages come, and keeps what it had", () => {
    const sim = makeSim(4);
    const load = emptyLoad();
    for (let i = 0; i < 40; i++) load.nodes.push(0, 0.5, 0, i === 0 ? 1 : 0);
    for (let i = 1; i < 40; i++) load.edges.push(i - 1, i);
    applyLoad(sim, load);
    for (let k = 0; k < 60; k++) advance(sim, 1 / 60);
    expect(sim.cap).toBeGreaterThanOrEqual(40);
    expect(sim.ecap).toBeGreaterThanOrEqual(39);
    expect(sim.active).toBe(40);
    expect(finite(sim)).toBe(true);
  });

  it("starts again on a reset", () => {
    const sim = loaded(50);
    settle(sim);
    const load = emptyLoad();
    load.reset = true;
    load.nodes.push(0, 1, 0, 1);
    applyLoad(sim, load);
    expect(sim.n).toBe(1);
    expect(sim.m).toBe(0);
    expect(sim.clock).toBe(0);
  });
});

describe("warm, replay and settled loads", () => {
  it("a warm load is a graph before the first frame", () => {
    const sim = loaded(120, "live");
    expect(sim.active).toBe(sim.n);
    expect(sim.alpha).toBeGreaterThan(0);
    expect(finite(sim)).toBe(true);
    // already well spread: nothing stacked
    let min = 1e9;
    for (let i = 0; i < sim.active; i++) for (let j = i + 1; j < sim.active; j++) min = Math.min(min, Math.hypot(sim.x[i] - sim.x[j], sim.y[i] - sim.y[j]));
    expect(min).toBeGreaterThan(1);
  });

  it("a replay enters its pages at their times", () => {
    const sim = loaded(100, "playback");
    expect(sim.active).toBe(0);
    for (let k = 0; k < 60 * 3; k++) advance(sim, 1 / 60);
    expect(sim.active).toBeGreaterThan(5);
    expect(sim.active).toBeLessThan(sim.n);
    for (let k = 0; k < 60 * 8; k++) advance(sim, 1 / 60);
    expect(sim.active).toBe(sim.n);
  });

  it("a settled replay (reduced motion) has its final layout first and only shows pages at their times", () => {
    const sim = loaded(100, "playback", true);
    expect(sim.settling).toBe(true);
    expect(advance(sim, 0.1)).toBe(false);
    let slices = 0;
    while (sim.settling || sim.alpha > 0) {
      settleSlice(sim, 50, 50);
      slices++;
      if (slices > 100) break;
    }
    expect(sim.active).toBe(sim.n);
    expect(sim.alpha).toBe(0);
    const at = Float32Array.from(sim.x.slice(0, sim.n));
    // nothing moves while pages show
    for (let k = 0; k < 60 * 9; k++) advance(sim, 1 / 60);
    expect(Array.from(sim.x.slice(0, sim.n))).toEqual(Array.from(at));
    expect(sim.seenT[sim.n - 1]).toBeGreaterThan(sim.seenT[1]);
  });
});

describe("helpers", () => {
  it("finds the page under a point, and none in empty space", () => {
    const sim = loaded(40);
    settle(sim);
    sim.clock = 100;
    const i = 9;
    expect(nearest(sim, sim.x[i] + 1, sim.y[i], 6)).toBe(i);
    expect(nearest(sim, 1e5, 1e5, 20)).toBe(-1);
  });

  it("bounds the graph by its middle, not its stragglers", () => {
    const sim = loaded(60);
    settle(sim);
    sim.x[30] = 9000;
    sim.y[30] = 9000;
    const box = { x0: 0, y0: 0, x1: 0, y1: 0 };
    extent(sim, box);
    expect(box.x1).toBeLessThan(2000);
    expect(box.x1).toBeGreaterThan(box.x0);
  });

  it("activates a page beside its neighbour by hand", () => {
    const sim = makeSim();
    const load = emptyLoad();
    load.nodes.push(0, 1, 0, 1, 0, 0.5, 99, 0);
    load.edges.push(0, 1);
    applyLoad(sim, load);
    activate(sim, 0, 0);
    activate(sim, 1, 0);
    expect(Math.hypot(sim.x[1], sim.y[1])).toBeLessThan(LINK);
  });
});

describe("cost", () => {
  // A wall-clock bound on a step measures the runner's load, not the layout, so a step is timed at a size and at twenty times it, doing the same
  // total work (twenty steps of the small one to one of the large), and the ratio is what is bounded. The layout reads about 6 (its neighbour search
  // costs a little more than its pages: 50 to 1,000 is 20 times the pages); one that compared every pair would read 20 times what it does.
  it("a step at 1,000 pages and 3,000 connections costs what its pages do, not their pairs", () => {
    let m = 0;
    const { small, large, ratio } = growth(
      (pages) => {
        const sim = loaded(pages);
        for (let k = 0; k < 20; k++) step(sim);
        if (pages === 1000) m = sim.m;
        return () => {
          sim.alpha = 0.3;
          step(sim);
        };
      },
      50,
      20,
    );
    expect(m).toBeGreaterThan(2000);
    expect(ratio, `50 pages twenty steps took ${small} ms, 1,000 took ${large} ms`).toBeLessThan(12);
  });
});
