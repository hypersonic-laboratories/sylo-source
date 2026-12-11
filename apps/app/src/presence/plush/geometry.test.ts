// The plush bots' outlines, shared by the Skia body (outlines.native.ts) and the web's flat twin (PlushBot.web.tsx): pinned to the numbers
// the Skia body was built from before they were shared (outlines.golden.json, generated from 8a28d29's outlines.native.ts), inside their
// 100-unit box, and with each body's top where the egg's bubble and the pod's frame expect it (BODY_TOP).
import { describe, expect, it } from "vitest";

import { BODY_TOP, OUTLINE } from "./geometry";
import GOLDEN from "./outlines.golden.json";
import { SHAPE_IDS } from "./shapes";

type Pt = [number, number];

/** Points along an absolute SVG path (M, L, Q, C, A, Z: what the outlines use), finely enough to read its extent to a tenth of a unit. */
function sample(d: string): Pt[] {
  const tokens = d.match(/[MLQCAZ]|-?\d*\.?\d+/g) ?? [];
  const pts: Pt[] = [];
  let at: Pt = [0, 0];
  let start: Pt = [0, 0];
  let i = 0;
  const num = () => Number(tokens[i++]);
  const curve = (f: (t: number) => Pt) => {
    for (let k = 1; k <= 200; k++) pts.push(f(k / 200));
  };
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M" || cmd === "L") {
      at = [num(), num()];
      if (cmd === "M") start = at;
      pts.push(at);
    } else if (cmd === "Q") {
      const p0 = at;
      const c: Pt = [num(), num()];
      const p: Pt = [num(), num()];
      curve((t) => [(1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p[1]]);
      at = p;
    } else if (cmd === "C") {
      const p0 = at;
      const c1: Pt = [num(), num()];
      const c2: Pt = [num(), num()];
      const p: Pt = [num(), num()];
      const b = (t: number, k: 0 | 1) => (1 - t) ** 3 * p0[k] + 3 * (1 - t) ** 2 * t * c1[k] + 3 * (1 - t) * t * t * c2[k] + t ** 3 * p[k];
      curve((t) => [b(t, 0), b(t, 1)]);
      at = p;
    } else if (cmd === "A") {
      // a half-turn arc (the pill's ends): about the midpoint of its chord, swept clockwise (sweep flag 1)
      const r = num();
      i += 4;
      const p: Pt = [num(), num()];
      const mid: Pt = [(at[0] + p[0]) / 2, (at[1] + p[1]) / 2];
      const a0 = Math.atan2(at[1] - mid[1], at[0] - mid[0]);
      curve((t) => [mid[0] + r * Math.cos(a0 + Math.PI * t), mid[1] + r * Math.sin(a0 + Math.PI * t)]);
      at = p;
    } else if (cmd === "Z") {
      at = start;
    } else throw new Error(`unexpected ${cmd} in ${d}`);
  }
  return pts;
}

/** The outline's points: its path sampled, and each circle's. */
function points(id: (typeof SHAPE_IDS)[number]): Pt[] {
  const { d, circles } = OUTLINE[id];
  const round = (circles ?? []).flatMap(([cx, cy, r]) =>
    Array.from({ length: 720 }, (_, k): Pt => [cx + r * Math.cos(k / 114.6), cy + r * Math.sin(k / 114.6)]),
  );
  return [...(d ? sample(d) : []), ...round];
}

describe("the plush bots' shared outlines", () => {
  it("are, number for number, the outlines the Skia body was built from before the web shared them", () => {
    expect(Object.keys(OUTLINE).sort()).toEqual(Object.keys(GOLDEN).sort());
    for (const id of SHAPE_IDS) expect(JSON.parse(JSON.stringify(OUTLINE[id])), id).toEqual(GOLDEN[id]);
  });

  it("each lies inside its 100-unit box, with room left round it for the canvas", () => {
    for (const id of SHAPE_IDS) {
      const pts = points(id);
      expect(pts.length, id).toBeGreaterThan(0);
      for (const [x, y] of pts) {
        expect(x, id).toBeGreaterThanOrEqual(5);
        expect(x, id).toBeLessThanOrEqual(95);
        expect(y, id).toBeGreaterThanOrEqual(5);
        expect(y, id).toBeLessThanOrEqual(95);
      }
    }
  });

  it("each body tops out where BODY_TOP says (the egg's bubble sits over it), within a unit", () => {
    for (const id of SHAPE_IDS) {
      const top = Math.min(...points(id).map(([, y]) => y));
      expect(Math.abs(top - BODY_TOP[id]), `${id}: top ${top.toFixed(2)}, BODY_TOP ${BODY_TOP[id]}`).toBeLessThanOrEqual(1);
    }
  });
});
