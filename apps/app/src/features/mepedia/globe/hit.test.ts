// Which page a touch is on: every page answers within a 44 pt target, and where targets overlap the nearest page wins.
import { describe, expect, it } from "vitest";

import { BACK_BODY, BACK_DOT_MIN, BACK_REACH, farDot, hitAt, POINTER_SLOP, TOUCH_REACH } from "./hit";
import type { Frame, NodeOut } from "./scene";

function node(i: number, x: number, y: number, r = 14, over: Partial<NodeOut> = {}): NodeOut {
  return { i, x, y, z: 0.8, r, a: 1, name: 0, card: 0, strong: false, bx: x - 20, by: y + r + 4, bw: 40, bh: 16, ...over };
}
const frame = (...front: NodeOut[]) => ({ front, back: [] as NodeOut[] }) as Frame;
const withBack = (front: NodeOut[], back: NodeOut[]) => ({ front, back }) as Frame;

describe("a page's touch target", () => {
  it("is 44 pt across however small the disc is drawn", () => {
    const f = frame(node(0, 100, 100, 8));
    expect(TOUCH_REACH * 2).toBe(44);
    for (const [dx, dy] of [
      [0, 0],
      [TOUCH_REACH - 0.5, 0],
      [0, -(TOUCH_REACH - 0.5)],
      [-15.5, 15.5],
    ])
      expect(hitAt(f, 100 + dx, 100 + dy, TOUCH_REACH)).toBe(0);
    expect(hitAt(f, 100 + TOUCH_REACH + 1, 100, TOUCH_REACH)).toBe(-1);
  });

  it("answers for a dim page too, and not for one that has not arrived", () => {
    expect(hitAt(frame(node(0, 50, 50, 14, { a: 0.1 })), 50, 50, TOUCH_REACH)).toBe(0);
    expect(hitAt(frame(node(0, 50, 50, 14, { a: 0.01 })), 50, 50, TOUCH_REACH)).toBe(-1);
  });

  it("is not there for a page on the far side or at the rim's edge", () => {
    expect(hitAt(frame(node(0, 50, 50, 14, { z: 0.01 })), 50, 50, TOUCH_REACH)).toBe(-1);
  });

  it("goes to the page the touch is plainly by, over another's name it is under", () => {
    // (100, 128) is on the upper page's name (box 118 to 134) and 6 pt from the lower page's centre: the lower one is what is touched
    const upper = node(0, 100, 100, 14, { name: 1, bx: 70, by: 118, bw: 60, bh: 16 });
    expect(hitAt(frame(upper, node(1, 100, 134, 14)), 100, 128, TOUCH_REACH)).toBe(1);
    // but not 25 pt from it, which is only near
    expect(hitAt(frame(upper, node(1, 100, 153, 14)), 100, 128, TOUCH_REACH)).toBe(0);
  });

  it("goes past a big disc's own edge where the disc is larger than the target", () => {
    expect(hitAt(frame(node(0, 100, 100, 30)), 100 + 29, 100, TOUCH_REACH)).toBe(0);
  });
});

describe("pages whose targets overlap", () => {
  it("give the touch to the page whose centre is nearest", () => {
    const f = frame(node(0, 100, 100), node(1, 120, 100));
    expect(hitAt(f, 108, 100, TOUCH_REACH)).toBe(0);
    expect(hitAt(f, 112, 100, TOUCH_REACH)).toBe(1);
    expect(hitAt(f, 110.5, 100, TOUCH_REACH)).toBe(1);
  });

  it("do not care which is in front, nor which comes first", () => {
    const a = node(0, 100, 100, 14, { z: 0.3 });
    const b = node(1, 118, 100, 14, { z: 0.9 });
    expect(hitAt(frame(a, b), 104, 100, TOUCH_REACH)).toBe(0);
    expect(hitAt(frame(b, a), 104, 100, TOUCH_REACH)).toBe(0);
  });

  it("let a touch on a drawn disc keep it over a page that is only near", () => {
    // 30 pt apart: the touch is on the big disc, 4 pt from its edge, and closer to the small page's centre
    const f = frame(node(0, 100, 100, 28), node(1, 127, 100, 6));
    expect(hitAt(f, 120, 100, TOUCH_REACH)).toBe(0);
  });

  it("let a name keep its page over the target of the page below it", () => {
    // (100, 130) is on the upper page's name (its box runs 118 to 134), and 20 pt from the lower page's centre
    const upper = node(0, 100, 100, 14, { name: 1, bx: 70, by: 118, bw: 60, bh: 16 });
    const lower = node(1, 100, 150, 14);
    expect(hitAt(frame(upper, lower), 100, 130, TOUCH_REACH)).toBe(0);
    // with no name showing, the nearer centre has it
    expect(hitAt(frame(node(0, 100, 100, 14), lower), 100, 130, TOUCH_REACH)).toBe(1);
  });
});

describe("a page on the far side", () => {
  const far = (i: number, x: number, y: number) => node(i, x, y, 3, { z: -0.6, a: 0.4 });

  it("answers close to its dot, so a tap on it brings it round", () => {
    const f = withBack([], [far(0, 100, 100)]);
    expect(hitAt(f, 100 + BACK_REACH - 1, 100, TOUCH_REACH)).toBe(0);
    expect(hitAt(f, 100 + BACK_REACH + 2, 100, TOUCH_REACH)).toBe(-1);
  });

  it("has the same 44 pt target as a page on the front, however small its dot", () => {
    expect(BACK_REACH).toBe(TOUCH_REACH);
    const f = withBack([], [far(0, 100, 100)]);
    for (const [dx, dy] of [
      [21, 0],
      [0, -21],
      [-15, 15],
    ])
      expect(hitAt(f, 100 + dx, 100 + dy, TOUCH_REACH)).toBe(0);
  });

  it("is drawn at least 7 pt across and never so faint it cannot be found", () => {
    const small = farDot({ r: 3, a: 1, z: -0.6 });
    expect(small.r).toBe(BACK_DOT_MIN);
    expect(BACK_DOT_MIN * 2).toBeGreaterThanOrEqual(7);
    // a page that matters little (a disc at 0.6) or recedes while another is picked (0.32) still has most of a whole dot's ink
    expect(farDot({ r: 3, a: 0.6, z: -0.6 }).a).toBeGreaterThanOrEqual(farDot({ r: 3, a: 1, z: -0.6 }).a * 0.99);
    expect(farDot({ r: 3, a: 0.32, z: -0.6 }).a).toBeGreaterThan(0.35);
    // a page the first moment has not brought in is not there, and one at the rim comes in from nothing
    expect(farDot({ r: 3, a: 0, z: -0.6 }).a).toBe(0);
    expect(farDot({ r: 3, a: 1, z: -0.01 }).a).toBeLessThan(0.05);
  });

  it("wins right on its dot over the target of a front page lying over it, and loses to that page's disc", () => {
    // the front page's disc spans 114 to 142 and its target 106 to 150; the dot is at 100
    const f = withBack([node(1, 128, 100, 14)], [far(0, 100, 100)]);
    expect(hitAt(f, 100 + BACK_BODY - 2, 100, TOUCH_REACH)).toBe(0);
    expect(hitAt(f, 100 + BACK_BODY + 2, 100, TOUCH_REACH)).toBe(1);
    expect(hitAt(f, 116, 100, TOUCH_REACH)).toBe(1);
  });

  it("is picked by a touch right on its dot even beside a front page's disc", () => {
    // the front page's disc ends 4 pt short of the touch and its centre is 12 pt away; the dot is under the finger
    const f = withBack([node(1, 112, 100, 8)], [far(0, 100, 100)]);
    expect(hitAt(f, 100, 100, TOUCH_REACH)).toBe(0);
    expect(hitAt(f, 108, 100, TOUCH_REACH)).toBe(1);
  });

  it("never takes a touch from a page on the front, and leaves the empty globe empty", () => {
    expect(hitAt(withBack([node(1, 105, 100, 14)], [far(0, 100, 100)]), 102, 100, TOUCH_REACH)).toBe(1);
    expect(hitAt(withBack([], [far(0, 100, 100)]), 150, 150, TOUCH_REACH)).toBe(-1);
  });
});

describe("a pointer", () => {
  it("keeps to a disc and a hair past it", () => {
    const f = frame(node(0, 100, 100, 14));
    expect(hitAt(f, 100 + 14 + POINTER_SLOP - 0.5, 100, 0, POINTER_SLOP)).toBe(0);
    expect(hitAt(f, 100 + 14 + POINTER_SLOP + 1, 100, 0, POINTER_SLOP)).toBe(-1);
  });
});
