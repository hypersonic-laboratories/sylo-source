/**
 * The plush bots' outlines as plain geometry, in a 100 × 100 box: an SVG path, or a union of circles (with an extra path for
 * the cloud's flat base). Pure, so both renderers draw the same shape: Skia builds its paths from these (outlines.native.ts),
 * and the web's flat twin draws them as they are (PlushBot.web.tsx). Rounded everywhere: a plush toy has no sharp edge.
 *
 *   OUTLINE.star     // { d: "M…Z" }
 *   OUTLINE.clover   // { circles: [[50, 50, 24], …] }
 */
import type { ShapeId } from "./shapes";

type Pt = [number, number];
export type Outline = { readonly d?: string; readonly circles?: readonly (readonly [number, number, number])[] };

const f = (n: number) => n.toFixed(2);

/** A polygon with every corner rounded by `r` (a quadratic through the corner). */
function roundedPolygon(pts: Pt[], r: number): string {
  const n = pts.length;
  let d = "";
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const a = pts[(i - 1 + n) % n];
    const b = pts[(i + 1) % n];
    const toward = (q: Pt, k: number): Pt => {
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const len = Math.hypot(dx, dy);
      const t = Math.min(k, len / 2) / len;
      return [p[0] + dx * t, p[1] + dy * t];
    };
    const s = toward(a, r);
    const e = toward(b, r);
    d += `${i === 0 ? "M" : "L"}${f(s[0])} ${f(s[1])} Q${f(p[0])} ${f(p[1])} ${f(e[0])} ${f(e[1])} `;
  }
  return `${d}Z`;
}

/** Points of a regular polygon (or a star, with `inner`), `start` degrees round from +x, clockwise. */
function ring(cx: number, cy: number, outer: number, count: number, start: number, inner?: number): Pt[] {
  const pts: Pt[] = [];
  const steps = inner ? count * 2 : count;
  for (let i = 0; i < steps; i++) {
    const r = inner && i % 2 ? inner : outer;
    const a = ((start + (360 * i) / steps) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/** A closed curve through the points (a Catmull-Rom spline as cubics): organic outlines. */
function smoothLoop(pts: Pt[]): string {
  const n = pts.length;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])} `;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])} `;
  }
  return `${d}Z`;
}

export const OUTLINE: Record<ShapeId, Outline> = {
  circle: { circles: [[50, 51, 40]] },
  square: {
    d: roundedPolygon(
      [
        [14, 15],
        [86, 15],
        [86, 87],
        [14, 87],
      ],
      20,
    ),
  },
  hexagon: { d: roundedPolygon(ring(50, 51, 42, 6, 0), 11) },
  triangle: {
    d: roundedPolygon(
      [
        [50, 10],
        [92, 86],
        [8, 86],
      ],
      15,
    ),
  },
  shield: { d: "M24 14 Q50 9 76 14 Q86 16 86 26 L86 48 Q86 76 54 92 Q50 94 46 92 Q14 76 14 48 L14 26 Q14 16 24 14 Z" },
  star: { d: roundedPolygon(ring(50, 54, 46, 5, -90, 23), 7) },
  flower: { circles: [[50, 50, 27], ...ring(50, 50, 25, 6, -90).map(([x, y]) => [x, y, 17] as const)] },
  clover: {
    circles: [
      [50, 50, 24],
      [50, 29, 21],
      [71, 50, 21],
      [50, 71, 21],
      [29, 50, 21],
    ],
  },
  ghost: {
    d: "M16 48 C16 26 32 12 50 12 C68 12 84 26 84 48 L84 82 Q84 90 77 88 Q71 86 66 81 Q61 76 56 82 Q50 90 44 82 Q39 76 34 81 Q29 86 23 88 Q16 90 16 82 Z",
  },
  cloud: {
    circles: [
      [31, 58, 19],
      [50, 43, 24],
      [70, 55, 20],
    ],
    d: "M22 62 L80 62 Q88 62 88 70 Q88 80 78 80 L22 80 Q12 80 12 70 Q12 62 22 62 Z",
  },
  pill: { d: "M36 26 L64 26 A25 25 0 0 1 64 76 L36 76 A25 25 0 0 1 36 26 Z" },
  drop: { d: "M50 10 C54 18 82 40 82 60 C82 78 68 90 50 90 C32 90 18 78 18 60 C18 40 46 18 50 10 Z" },
  blob: {
    d: smoothLoop([
      [50, 13],
      [74, 19],
      [87, 42],
      [82, 70],
      [60, 88],
      [34, 86],
      [15, 66],
      [16, 38],
      [28, 20],
    ]),
  },
  heart: { d: "M50 88 C40 80 12 64 12 39 C12 24 23 15 35 15 C42 15 47 19 50 24 C53 19 58 15 65 15 C77 15 88 24 88 39 C88 64 60 80 50 88 Z" },
};

/**
 * The topmost point of each body in its 100-unit box, and its base: where a bubble sits above it and where it stands. Read off the
 * outlines above (a star's top point less its rounding, a cloud's middle puff).
 */
export const BODY_TOP: Record<ShapeId, number> = {
  circle: 11,
  square: 15,
  hexagon: 14,
  triangle: 17,
  shield: 11,
  star: 11,
  flower: 8,
  clover: 8,
  ghost: 12,
  cloud: 19,
  pill: 26,
  drop: 10,
  blob: 13,
  heart: 15,
};
