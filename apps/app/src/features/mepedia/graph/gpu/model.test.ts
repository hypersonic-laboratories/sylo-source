import { describe, expect, it } from "vitest";

import { factsGrowthOf } from "../facts-growth";
import { growthOf } from "../growth";
import { syntheticPages } from "../synthetic";
import {
  boxOf,
  FRAME_MIN_SPAN,
  FRAME_SHRINK,
  FRAME_SLACK,
  framedBox,
  GPU_MAX_NODES,
  GPU_NAMES,
  GPU_SPACE,
  gpuLoadOf,
  linkStrengths,
  loadKeyOf,
  needsFraming,
  REDUCED_REVEAL_MS,
  revealPlan,
  seeded,
  spaceFor,
  startPositions,
} from "./model";

describe("the load the GPU graph is sent", () => {
  const pages = syntheticPages(3000);
  const growth = growthOf(pages, undefined, GPU_MAX_NODES);
  const load = gpuLoadOf(growth);

  it("holds every page the growth does, past the pages graph's own cap", () => {
    expect(growth.nodes.length).toBeGreaterThan(1500);
    expect(load.ids.length).toBe(growth.nodes.length);
    expect(load.nodes.length).toBe(growth.nodes.length * 3);
    expect(load.edges.length).toBe(growth.edges.length * 2);
  });

  it("keeps every connection inside the nodes", () => {
    for (const v of load.edges) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(load.ids.length);
    }
  });

  it("names you first, then the heaviest, and no more than the few", () => {
    expect(load.names.length).toBe(GPU_NAMES);
    expect(load.names[0][0]).toBe(growth.index.get(growth.nodes.find((n) => n.centre)?.id ?? "") ?? 0);
    const weights = load.names.slice(1).map(([i]) => load.nodes[i * 3 + 1]);
    expect([...weights].sort((a, b) => b - a)).toEqual(weights);
  });

  it("is plain JSON: it crosses to a web view and back unchanged", () => {
    expect(JSON.parse(JSON.stringify(load))).toEqual(load);
  });

  it("carries a fact's fine name and flag in the facts view", () => {
    const facts = [{ key: "a", text: "Climbs on Tuesdays", at: 5, page: undefined, sensitive: false, lineId: "l1" }];
    const g = factsGrowthOf(pages.slice(0, 20), facts as never, GPU_MAX_NODES, 100);
    const l = gpuLoadOf(g);
    const at = g.index.get("fact:a") as number;
    expect(l.nodes[at * 3 + 2] & 2).toBe(2);
    expect(l.fine).toEqual([[at, "Climbs on Tuesdays"]]);
  });
});

describe("loadKeyOf", () => {
  const a = gpuLoadOf(growthOf(syntheticPages(400), undefined, GPU_MAX_NODES));
  it("is the same for the same graph, built twice", () => {
    expect(loadKeyOf(gpuLoadOf(growthOf(syntheticPages(400), undefined, GPU_MAX_NODES)))).toBe(loadKeyOf(a));
  });
  it("changes with a page, a weight or a connection", () => {
    const more = gpuLoadOf(growthOf(syntheticPages(401), undefined, GPU_MAX_NODES));
    expect(loadKeyOf(more)).not.toBe(loadKeyOf(a));
    const heavier = { ...a, nodes: a.nodes.map((v, i) => (i === 4 ? v + 1 : v)) };
    expect(loadKeyOf(heavier)).not.toBe(loadKeyOf(a));
    const rewired = { ...a, edges: a.edges.map((v, i) => (i === 3 ? (v + 1) % a.ids.length : v)) };
    expect(loadKeyOf(rewired)).not.toBe(loadKeyOf(a));
  });
});

describe("startPositions", () => {
  const load = gpuLoadOf(growthOf(syntheticPages(200), undefined, GPU_MAX_NODES));
  const middle: [number, number] = [4096, 4096];

  it("keeps the place a page had, by id", () => {
    const before = new Map<string, [number, number]>([[load.ids[5], [100, 200]]]);
    const out = startPositions(load, before, middle, 500, seeded(1));
    expect([out[10], out[11]]).toEqual([100, 200]);
  });

  it("starts a new page beside a connected page that has a place, and a lone one within the spread", () => {
    const k = 0;
    const a = load.edges[k * 2];
    const b = load.edges[k * 2 + 1];
    const before = new Map<string, [number, number]>([[load.ids[a], [1000, 1000]]]);
    const out = startPositions(load, before, middle, 500, seeded(1));
    expect(Math.hypot(out[b * 2] - 1000, out[b * 2 + 1] - 1000)).toBeLessThan(500 * 0.08 * 1.6);
    for (let i = 0; i < load.ids.length; i++) {
      if (i === a || i === b) continue;
      expect(Number.isFinite(out[i * 2])).toBe(true);
    }
  });

  it("is the same every time for the same seed", () => {
    expect(startPositions(load, new Map(), middle, 500, seeded(9))).toEqual(startPositions(load, new Map(), middle, 500, seeded(9)));
  });
});

describe("linkStrengths", () => {
  it("is weaker between two well connected pages than where one end is a leaf", () => {
    const load = { ids: ["a", "b", "c", "d"], nodes: new Array(12).fill(0), edges: [0, 1, 0, 2, 0, 3, 1, 2], names: [], fine: [] };
    const s = linkStrengths(load);
    expect(s[2]).toBe(1);
    expect(s[3]).toBeCloseTo(0.5, 5);
    expect(s[2]).toBeGreaterThan(s[3]);
  });
});

describe("sizeScale", () => {
  it("leaves a graph the pages graph's size alone and thins a crowd", async () => {
    const { sizeScale } = await import("./model");
    expect(sizeScale(800)).toBe(1);
    expect(sizeScale(1500)).toBe(1);
    expect(sizeScale(6000)).toBeCloseTo(0.5, 2);
    expect(sizeScale(100000)).toBe(0.34);
  });
});

describe("revealPlan", () => {
  it("never holds the picture back with motion on", () => {
    expect(revealPlan(false)).toEqual({ hide: false, afterMs: 0 });
  });
  it("holds it back with reduced motion only until a short time has passed, so the stage is never blank for the layout's whole cooling", () => {
    const plan = revealPlan(true);
    expect(plan.hide).toBe(true);
    expect(plan.afterMs).toBe(REDUCED_REVEAL_MS);
    expect(plan.afterMs).toBeGreaterThan(0);
    expect(plan.afterMs).toBeLessThanOrEqual(3000);
  });
});

describe("spaceFor", () => {
  // cosmos halves a space that is not under the card's largest texture, and a layout started in the middle of the asked-for space then drifts
  it("asks for a room the card keeps, so the layout starts in the middle of the room it gets", () => {
    for (const maxTexture of [4096, 8192, 16384, 32768]) {
      const space = spaceFor(maxTexture);
      expect(space).toBeLessThan(maxTexture);
      expect(space).toBeLessThanOrEqual(GPU_SPACE);
    }
    expect(spaceFor(8192)).toBe(4096);
    expect(spaceFor(16384)).toBe(GPU_SPACE);
  });
  it("keeps the full room when the card does not say", () => {
    expect(spaceFor(Number.NaN)).toBe(GPU_SPACE);
    expect(spaceFor(0)).toBe(GPU_SPACE);
  });
});

describe("the camera's framing", () => {
  const framed = [0, 0, 100, 60] as const;

  it("is the box round every placed node, and none when nothing is placed", () => {
    expect(boxOf([10, 20, -5, 40, Number.NaN, Number.NaN, 30, 0])).toEqual([-5, 0, 30, 40]);
    expect(boxOf([Number.NaN, Number.NaN])).toBeNull();
  });

  it("grows a box of a few units to the least room the camera frames, about its middle, and leaves a larger one alone", () => {
    const small = framedBox([100, 50, 107, 51]);
    expect(small[2] - small[0]).toBe(FRAME_MIN_SPAN);
    expect(small[3] - small[1]).toBe(FRAME_MIN_SPAN);
    expect((small[0] + small[2]) / 2).toBeCloseTo(103.5);
    expect((small[1] + small[3]) / 2).toBeCloseTo(50.5);
    expect(framedBox([0, 0, 100, 60])).toEqual([0, 0, 100, 60]);
    expect(framedBox([0, 0, 100, 4])).toEqual([0, -8, 100, 12]);
  });

  it("leaves the camera still while the graph wobbles inside its frame", () => {
    const s = FRAME_SLACK * 100 * 0.9;
    expect(needsFraming(framed, [-s, -s, 100 + s, 60 + s])).toBe(false);
    expect(needsFraming(framed, [4, 3, 96, 57])).toBe(false);
    expect(needsFraming(framed, [s / 2, 0, 100, 60])).toBe(false);
    // one side only falling in is not a smaller graph yet
    expect(needsFraming(framed, [0, 12, 100, 48])).toBe(false);
  });

  it("frames again when the graph outgrows the frame on any side, or both its sides shrink well inside it", () => {
    const s = FRAME_SLACK * 100 * 1.1;
    expect(needsFraming(framed, [-s, 0, 100, 60])).toBe(true);
    expect(needsFraming(framed, [0, 0, 100, 60 + s])).toBe(true);
    // a graph drifting off the middle of the frame, though still inside it
    expect(needsFraming(framed, [s, 0, 100, 60])).toBe(true);
    const k = FRAME_SHRINK * 0.95;
    expect(needsFraming(framed, [20, 10, 20 + 100 * k, 10 + 60 * k])).toBe(true);
  });

  it("frames a graph that has no frame yet, and nothing when nothing is placed", () => {
    expect(needsFraming(null, framed)).toBe(true);
    expect(needsFraming(framed, null)).toBe(false);
  });
});
