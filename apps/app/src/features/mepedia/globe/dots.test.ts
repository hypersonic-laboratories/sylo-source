// The dotted lines' dots (./dots, ./scene): fixed to their lines, so a turn carries them with the line and only the flow moves them
// along it; spaced DOT apart at rest, a dot coming up between each two as you come close, fading in, never popping.
import { describe, expect, it } from "vitest";

import { YOU } from "../types";

import { DOT, dotAlpha, dotPhase, dotSpacing, dotsAlong, FLOW, firstDot, SPLIT_FROM, SPLIT_FULL } from "./dots";
import type { GInk, GModel, GPage } from "./model";
import { LOOKS } from "./nodes";
import { type CamIn, type Frame, frameOf, type StateIn } from "./scene";
import { arcPoints } from "./sphere";

describe("where a line's dots sit", () => {
  it("are DOT apart at rest, from the phase on, and the same for the same line whatever else changes", () => {
    const along = dotsAlong([10, 20, 5], 2, dotSpacing(1));
    // piece, how far along it, brightness: 2, 8 on the first piece; 4, 10, 16 on the second; 2 on the third
    expect(along).toEqual([0, 0.2, 1, 0, 0.8, 1, 1, 0.2, 1, 1, 0.5, 1, 1, 0.8, 1, 2, 0.4, 1]);
    expect(dotsAlong([10, 20, 5], 2, dotSpacing(1))).toEqual(along);
  });

  it("flow on together with the clock, FLOW pt a second, and hold still at 0 (Reduce Motion, out of sight)", () => {
    expect(dotPhase(0)).toBe(0);
    expect(dotPhase(-3)).toBe(0);
    expect(dotPhase(Number.NaN)).toBe(0);
    expect(dotPhase(0.5)).toBeCloseTo(FLOW * 0.5);
    // a whole step later every dot is where the next one was
    expect(dotPhase(DOT / FLOW + 0.1)).toBeCloseTo(dotPhase(0.1));
  });

  it("come up between each two from SPLIT_FROM, fading in by SPLIT_FULL, the whole dots never moving", () => {
    expect(dotSpacing(1)).toEqual({ step: DOT, between: 1 });
    expect(dotSpacing(SPLIT_FROM - 0.01).step).toBe(DOT);
    expect(dotSpacing(SPLIT_FROM)).toEqual({ step: DOT / 2, between: 0 });
    expect(dotSpacing(SPLIT_FULL).between).toBe(1);
    expect(dotSpacing(3).between).toBe(1);
    const wide = dotsAlong([30], 1, dotSpacing(1));
    const close = dotsAlong([30], 1, dotSpacing((SPLIT_FROM + SPLIT_FULL) / 2));
    // the whole dots are where they were; the ones between are half there
    const triples = (xs: number[]) => xs.flatMap((_, i) => (i % 3 === 0 ? [xs.slice(i, i + 3)] : []));
    expect(triples(close).filter(([, , a]) => a === 1)).toEqual(triples(wide));
    const between = triples(close).filter(([, , a]) => a !== 1);
    expect(between.length).toBe(triples(wide).length);
    for (const [, , a] of between) expect(a).toBe(0.5);
  });

  it("count from a whole dot, so the ones in between are always the odd ones", () => {
    const half = dotSpacing(SPLIT_FULL);
    const first = firstDot(1, half);
    expect(first.along).toBe(1);
    expect(first.k % 2).toBe(0);
    expect(firstDot(4, half)).toEqual({ along: 1, k: 1 });
    expect(dotAlpha(1, dotSpacing(SPLIT_FROM))).toBe(0);
    expect(dotAlpha(1, dotSpacing(1))).toBe(1);
  });
});

// ── the scene: a turn carries every dot with its line

const look = LOOKS.phone;
const pageAt = (id: string, v: { x: number; y: number; z: number }, ring: 0 | 1): GPage => ({
  id,
  you: id === YOU,
  ring,
  kind: "person",
  group: "people",
  ...v,
  r: look.disc[ring],
  label: id,
  lw: 30,
  cw: 30,
  role: "",
  rw: 0,
  hue: "#4A93D6",
  tint: "#223344",
  ink: "#FFFFFF",
  onSolid: "#FFFFFF",
  initial: "A",
  photo: null,
  dim: 1,
});

/** You and one page up and to the left of you, linked: one line across the face of the globe. */
function lineModel(): GModel {
  const n = Math.hypot(-0.5, -0.35, 0.79);
  const pages = [pageAt(YOU, { x: 0, y: 0, z: 1 }, 0), pageAt("ana", { x: -0.5 / n, y: -0.35 / n, z: 0.79 / n }, 1)];
  const links = [{ a: 0, b: 1, spoke: true, pts: arcPoints(pages[0], pages[1]) }];
  return { pages, links, you: 0, kin: [[1], [0]], stars: [], ink: { line: "#999999" } as unknown as GInk, look, text: 1, photos: [], quiet: 0 };
}

const CAM: CamIn = { yaw: 0, pitch: 0, zoom: 1, w: 390, h: 520, cx: 195, cy: 260, r0: 160 };
const STILL: StateIn = { sel: -1, selT: 0, back: 1, focus: [], focusT: 0, hover: -1, reveal: 1, light: -1, t: 0 };

/** Every dot's height on the stage, in order (a turn about the poles keeps a point's height, so a dot fixed to its line keeps its own). */
const heights = (f: Frame) =>
  f.dots
    .flatMap((r) => r.pts.filter((_, i) => i % 2 === 1))
    .map((y) => Math.round(y * 1e6) / 1e6)
    .sort((a, b) => a - b);

describe("a line's dots as the globe turns", () => {
  const m = lineModel();

  it("stay on the line where they were: a turn about the poles moves none of them up or down", () => {
    const rest = heights(frameOf(m, CAM, STILL));
    expect(rest.length).toBeGreaterThan(10);
    for (const yaw of [0.15, 0.4, -0.3]) expect(heights(frameOf(m, { ...CAM, yaw }, STILL))).toEqual(rest);
    // and the flow moves them all the same at any turn
    const t = 0.37;
    expect(heights(frameOf(m, { ...CAM, yaw: 0.4 }, { ...STILL, t }))).toEqual(heights(frameOf(m, CAM, { ...STILL, t })));
  });

  it("are DOT apart along the line on the globe at rest, however it is turned", () => {
    for (const yaw of [0, 0.5]) {
      const f = frameOf(m, { ...CAM, yaw }, STILL);
      const pts = f.dots.flatMap((r) => r.pts);
      // on the stage, never further apart than DOT (a line tipped away from you foreshortens, and its dots close up as it does)
      const gaps: number[] = [];
      for (let i = 2; i < pts.length; i += 2) gaps.push(Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
      for (const g of gaps) expect(g).toBeLessThanOrEqual(DOT + 0.05);
      if (yaw === 0) for (const g of gaps) expect(g).toBeGreaterThan(DOT * 0.7);
    }
  });
});
