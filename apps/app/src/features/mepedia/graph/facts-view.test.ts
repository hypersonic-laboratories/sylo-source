import { afterEach, describe, expect, it, vi } from "vitest";

import type { FrontFact } from "../front/new-view";
import { factsGrowthOf } from "./facts-growth";
import { makeFeed } from "./feed";
import { COST_THIRD, grabNode } from "./force";
import { loadInto, makeState, resize, tick } from "./state";
import { syntheticPages } from "./synthetic";

/** A person with 29 pages and 442 facts, most on a few pages: the account the owner looked at. */
function world(facts = 442) {
  const pages = syntheticPages(29);
  const list: FrontFact[] = [];
  for (let i = 0; i < facts; i++) {
    // a few pages hold most of the facts
    const page = pages[1 + Math.floor((((i * 7919) % 1000) ** 2 / 1000 ** 2) * 28)];
    list.push({ key: `f${i}`, lineId: `f${i}`, text: `a fact number ${i} about ${page.name}`, at: 1000 + i, sensitive: false, page });
  }
  return { pages, facts: list };
}

function opened(w: number, h: number, facts = 442) {
  const { pages, facts: list } = world(facts);
  const s = makeState();
  resize(s, w, h);
  const load = makeFeed().next(factsGrowthOf(pages, list), { mode: "live", durationMs: 8000, reduced: false }, "facts");
  if (load) loadInto(s, load);
  return s;
}

afterEach(() => vi.restoreAllMocks());

/** Every step costs `ms` of the (mocked) clock: a software-rendered emulator takes a dozen. */
function slowSteps(ms: number) {
  let t = 0;
  vi.spyOn(performance, "now").mockImplementation(() => {
    t += ms;
    return t;
  });
}

describe("the Facts view goes to sleep once it has settled", () => {
  it("on a device that draws five frames a second, within a quarter of a minute", () => {
    slowSteps(COST_THIRD + 4);
    const s = opened(390, 300);
    const GAP = 0.2;
    const drawn: boolean[] = [];
    for (let f = 0; f < 200; f++) drawn.push(tick(s, Math.min(0.05, GAP), GAP) !== null);
    // 200 frames at 0.2 s is 40 s of the person's time: the last 15 s (75 frames) draw nothing
    expect(drawn.slice(-75).filter(Boolean)).toHaveLength(0);
    expect(s.sim.alpha).toBe(0);
  });
  it("on a device that draws sixty a second, within eight seconds", () => {
    const s = opened(390, 300);
    const drawn: boolean[] = [];
    for (let f = 0; f < 1200; f++) drawn.push(tick(s, 1 / 60, 1 / 60) !== null);
    expect(drawn.slice(-120).filter(Boolean)).toHaveLength(0);
  });
  it("owes no time while it sleeps, so the first step after a wake is a frame's, not the whole sleep's", () => {
    const s = opened(390, 300);
    for (let f = 0; f < 1200; f++) tick(s, 1 / 60, 1 / 60);
    for (let f = 0; f < 600; f++) tick(s, 1 / 60, 1 / 60);
    expect(s.sim.alpha).toBe(0);
    expect(s.sim.owed).toBe(0);
  });
  it("and wakes for a hand", () => {
    const s = opened(390, 300);
    for (let f = 0; f < 1200; f++) tick(s, 1 / 60, 1 / 60);
    expect(tick(s, 1 / 60, 1 / 60)).toBeNull();
    s.dirty = true;
    expect(tick(s, 1 / 60, 1 / 60)).not.toBeNull();
  });
});

/** The layout the card shows, settled: the stage and where everything is on it. */
function settled(w: number, h: number) {
  const s = opened(w, h);
  let last = null as ReturnType<typeof tick>;
  for (let f = 0; f < 1500; f++) last = tick(s, 1 / 60, 1 / 60) ?? last;
  s.dirty = true;
  const b = tick(s, 1 / 60, 1 / 60) ?? last;
  return { s, b };
}

describe("the Facts view at its default zoom, on a phone's card", () => {
  it("names only the few pages that matter, and no name lies over another", () => {
    const { b } = settled(390, 300);
    const names = b?.labels ?? [];
    expect(names.length).toBeGreaterThan(0);
    expect(names.length).toBeLessThanOrEqual(8);
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++) {
        const a = names[i];
        const c = names[j];
        // a line apart from the next by more than a line's own height, or a name's width and a clear gap beside it
        const apartX = Math.abs(a.x - c.x) >= (a.w + c.w) / 2 + 16;
        const apartY = Math.abs(a.y - c.y) >= 20;
        expect(
          apartX || apartY,
          `${a.text}@${a.x.toFixed(0)},${a.y.toFixed(0)} w${a.w.toFixed(0)} vs ${c.text}@${c.x.toFixed(0)},${c.y.toFixed(0)} w${c.w.toFixed(0)}`,
        ).toBe(true);
      }
  });
  it("fills its card: the layout takes most of the stage and loses none of it off an edge", () => {
    const { s } = settled(390, 300);
    const xs: number[] = [];
    const ys: number[] = [];
    const k = s.cam.k;
    for (let i = 1; i < s.sim.active; i++) {
      xs.push(s.w / 2 + s.cam.tx + s.sim.x[i] * k);
      ys.push(s.h / 2 + s.cam.ty + s.sim.y[i] * k);
    }
    const q = (a: number[], p: number) => [...a].sort((u, v) => u - v)[Math.floor(p * (a.length - 1))];
    // the middle nine tenths of the nodes span most of the card's height, and nearly all nodes are inside the card
    expect(q(ys, 0.95) - q(ys, 0.05), `span ${q(ys, 0.95) - q(ys, 0.05)}`).toBeGreaterThan(300 * 0.62);
    const inside = xs.filter((x, i) => x > 0 && x < 390 && ys[i] > 0 && ys[i] < 300).length;
    expect(inside / xs.length, `inside ${inside / xs.length}`).toBeGreaterThan(0.97);
  });
});

describe("holding a fact in the Facts view", () => {
  it("brings its page and the facts beside it visibly along within a quarter of a second", () => {
    const s = opened(390, 300);
    for (let f = 0; f < 1500; f++) tick(s, 1 / 60, 1 / 60);
    const sim = s.sim;
    // a fact (a leaf) and the page it hangs from
    let leaf = -1;
    let page = -1;
    for (let e = 0; e < sim.m && leaf < 0; e++) {
      const a = sim.ea[e];
      const b = sim.eb[e];
      if (sim.deg[b] === 1 && sim.deg[a] > 8 && a !== 0) {
        leaf = b;
        page = a;
      }
    }
    expect(leaf).toBeGreaterThan(0);
    const sibs: number[] = [];
    for (let e = 0; e < sim.m; e++) if (sim.ea[e] === page && sim.eb[e] !== leaf && sim.deg[sim.eb[e]] === 1) sibs.push(sim.eb[e]);
    expect(sibs.length).toBeGreaterThan(3);
    const px = sim.x[page];
    const py = sim.y[page];
    const sx = sibs.map((i) => sim.x[i]);
    const sy = sibs.map((i) => sim.y[i]);
    const gx = sim.x[leaf] + 120;
    const gy = sim.y[leaf];
    grabNode(sim, leaf, gx, gy);
    // fifteen frames, a quarter of a second
    for (let f = 0; f < 15; f++) tick(s, 1 / 60, 1 / 60);
    const pageMoved = Math.hypot(sim.x[page] - px, sim.y[page] - py);
    const sibMoved = sibs.reduce((p, i, k) => p + Math.hypot(sim.x[i] - sx[k], sim.y[i] - sy[k]), 0) / sibs.length;
    const said = `page moved ${pageMoved.toFixed(1)} of 120, siblings ${sibMoved.toFixed(1)}`;
    expect(pageMoved, said).toBeGreaterThan(40);
    expect(sibMoved, said).toBeGreaterThan(12);
  });
});
