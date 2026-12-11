import { describe, expect, it } from "vitest";

import { makeFeed } from "./feed";
import { growthOf } from "./growth";
import { hit, loadInto, makeState, pan, pick, resetView, resize, tick, zoomAt } from "./state";
import { syntheticPages } from "./synthetic";

function ready(n: number, mode: "live" | "playback" = "live", reduced = false) {
  const s = makeState();
  resize(s, 390, 300);
  const load = makeFeed().next(growthOf(syntheticPages(n)), { mode, durationMs: 8000, reduced }, "k");
  if (load) loadInto(s, load);
  return s;
}

describe("a frame", () => {
  it("draws the first time, and not again once nothing moves", () => {
    const s = ready(30);
    expect(tick(s, 1 / 60)).not.toBeNull();
    let frames = 0;
    while (frames < 900 && tick(s, 1 / 60) !== null) frames++;
    expect(frames).toBeLessThan(900);
    expect(tick(s, 1 / 60)).toBeNull();
    expect(tick(s, 1 / 60)).toBeNull();
  });

  it("draws nothing before the stage has a size", () => {
    const s = makeState();
    expect(tick(s, 1 / 60)).toBeNull();
  });

  it("fits the graph in the stage, and follows it as it grows", () => {
    const s = ready(200, "playback");
    const ks: number[] = [];
    for (let f = 0; f < 60 * 8; f++) {
      tick(s, 1 / 60);
      if (f % 120 === 119) ks.push(s.cam.k);
    }
    expect(ks[ks.length - 1]).toBeLessThan(ks[0]);
    s.dirty = true;
    const b = tick(s, 1 / 60);
    // every disc in frame at the end
    for (const batch of b?.discs ?? []) for (let i = 0; i < batch.length; i += 2) expect(batch[i]).toBeGreaterThan(-40);
  });

  it("holds the view where a hand put it", () => {
    const s = ready(60);
    for (let f = 0; f < 100; f++) tick(s, 1 / 60);
    pan(s, 30, -20);
    const { tx, ty } = s.cam;
    for (let f = 0; f < 100; f++) tick(s, 1 / 60);
    expect(s.cam.tx).toBe(tx);
    expect(s.cam.ty).toBe(ty);
    resetView(s);
    for (let f = 0; f < 200; f++) tick(s, 1 / 60);
    expect(s.cam.tx).not.toBe(tx);
  });

  it("zooms about the point under the fingers", () => {
    const s = ready(60);
    for (let f = 0; f < 200; f++) tick(s, 1 / 60);
    const wx = (100 - s.w / 2 - s.cam.tx) / s.cam.k;
    zoomAt(s, 1.5, 100, 80);
    const wx2 = (100 - s.w / 2 - s.cam.tx) / s.cam.k;
    expect(wx2).toBeCloseTo(wx, 3);
  });

  it("finds the page under a touch", () => {
    const s = ready(60);
    for (let f = 0; f < 400; f++) tick(s, 1 / 60);
    const i = 12;
    const sx = s.w / 2 + s.cam.tx + s.sim.x[i] * s.cam.k;
    const sy = s.h / 2 + s.cam.ty + s.sim.y[i] * s.cam.k;
    expect(hit(s, sx + 2, sy - 1, 20)).toBe(i);
    expect(hit(s, -500, -500, 20)).toBe(-1);
  });

  it("steps the rest back when a page is picked, and puts them back", () => {
    const s = ready(60);
    for (let f = 0; f < 400; f++) tick(s, 1 / 60);
    pick(s, 12);
    const b = tick(s, 1 / 60);
    expect(b?.stepped).toBe(true);
    expect(b?.picked).not.toBeNull();
    expect(b?.litDiscs.some((d) => d.length > 0)).toBe(true);
    pick(s, -1);
    expect(tick(s, 1 / 60)?.stepped).toBe(false);
  });

  it("stands still while paused", () => {
    const s = ready(60, "playback");
    for (let f = 0; f < 120; f++) tick(s, 1 / 60);
    s.paused = true;
    const active = s.sim.active;
    for (let f = 0; f < 120; f++) tick(s, 1 / 60);
    expect(s.sim.active).toBe(active);
  });

  it("under reduced motion draws nothing until the layout is worked out, then every page appears where it will stay", () => {
    const s = ready(120, "playback", true);
    let blank = 0;
    while (tick(s, 1 / 60) === null && blank < 200) blank++;
    expect(blank).toBeGreaterThan(0);
    expect(blank).toBeLessThan(200);
    const x = Float32Array.from(s.sim.x.slice(0, s.sim.n));
    for (let f = 0; f < 60 * 9; f++) tick(s, 1 / 60);
    expect(Array.from(s.sim.x.slice(0, s.sim.n))).toEqual(Array.from(x));
    s.dirty = true;
    const b = tick(s, 1 / 60);
    const shown = (b?.discs ?? []).reduce((n, d) => n + d.length / 2, 0) + (b?.births.length ?? 0) / 6 + (b?.centre ? 1 : 0);
    expect(shown).toBeGreaterThan(100);
  });

  it("a live graph under reduced motion also comes to rest at once and stays still", () => {
    const s = ready(120, "live", true);
    for (let f = 0; f < 200; f++) tick(s, 1 / 60);
    const x = Float32Array.from(s.sim.x.slice(0, s.sim.n));
    for (let f = 0; f < 60 * 5; f++) tick(s, 1 / 60);
    expect(Array.from(s.sim.x.slice(0, s.sim.n))).toEqual(Array.from(x));
    expect(s.sim.active).toBe(s.sim.n);
  });

  it("draws names only for a few pages, and none over another", () => {
    const s = ready(300);
    for (let f = 0; f < 600; f++) tick(s, 1 / 60);
    s.dirty = true;
    const b = tick(s, 1 / 60);
    expect(b?.labels.length).toBeGreaterThan(0);
    expect(b?.labels.length).toBeLessThanOrEqual(12);
    for (let i = 0; i < (b?.labels.length ?? 0); i++)
      for (let j = i + 1; j < (b?.labels.length ?? 0); j++) {
        const p = b?.labels[i];
        const q = b?.labels[j];
        if (!p || !q) continue;
        const apart = Math.abs(p.x - q.x) >= (p.w + q.w) / 2 + 4 || Math.abs(p.y - q.y) >= 14;
        expect(apart).toBe(true);
      }
  });
});
