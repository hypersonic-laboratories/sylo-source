/**
 * The drawing at a page's head: shapes from the page's own title, in its tone, with no picture to fetch and nothing to pay for. A pure
 * function of (template, seed) to flat shapes in a 320 by 160 box, so it is the same on every device and is tested without a screen.
 *
 *   story    a poster: rays from a low point, a big disc, a halftone of dots
 *   explain  rings: one thing inside another, an arrow of dots across them
 *   compare  two discs that overlap, on two grounds
 *   guide    steps going up, each with a dot on its edge
 */
import type { PageTemplate } from "@sylo/protocol/client/doc-page";

export const ART_W = 320;
export const ART_H = 160;

/** Which of a tone's colours a shape takes, and how see-through it is. */
export type Shape =
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill: "a" | "b" | "c" | "ink"; opacity: number }
  | { kind: "circle"; x: number; y: number; r: number; fill: "a" | "b" | "c" | "ink"; opacity: number }
  | { kind: "poly"; points: string; fill: "a" | "b" | "c" | "ink"; opacity: number };

function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number) => Math.round(n * 10) / 10;

function halftone(x0: number, y0: number, cols: number, rows: number, step: number, grow: (c: number, r: number) => number): Shape[] {
  const dots: Shape[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const radius = grow(c, r);
      if (radius > 0.4) {
        dots.push({ kind: "circle", x: round(x0 + c * step + (r % 2 ? step / 2 : 0)), y: round(y0 + r * step), r: round(radius), fill: "ink", opacity: 0.55 });
      }
    }
  }
  return dots;
}

export function artOf(template: PageTemplate, seed: number): Shape[] {
  const rand = rng(seed);
  const shapes: Shape[] = [{ kind: "rect", x: 0, y: 0, w: ART_W, h: ART_H, fill: "a", opacity: 1 }];
  if (template === "story") {
    const cx = round(150 + rand() * 100);
    const cy = round(150 + rand() * 30);
    const count = 12 + Math.floor(rand() * 4) * 2;
    for (let i = 0; i < count; i += 2) {
      const a0 = Math.PI * (i / count) + Math.PI;
      const a1 = Math.PI * ((i + 1) / count) + Math.PI;
      const far = 420;
      shapes.push({
        kind: "poly",
        points: `${cx},${cy} ${round(cx + Math.cos(a0) * far)},${round(cy + Math.sin(a0) * far)} ${round(cx + Math.cos(a1) * far)},${round(cy + Math.sin(a1) * far)}`,
        fill: "c",
        opacity: 0.55,
      });
    }
    shapes.push({ kind: "circle", x: cx + 7, y: cy - 38 + 5, r: 56, fill: "ink", opacity: 0.85 });
    shapes.push({ kind: "circle", x: cx, y: cy - 38, r: 56, fill: "b", opacity: 1 });
    shapes.push(...halftone(8, 70, 9, 8, 11, (c, r) => 3.4 - (c + (7 - r)) * 0.36));
  } else if (template === "explain") {
    const cx = round(190 + rand() * 40);
    const cy = 80;
    for (const [i, r] of [70, 52, 34, 17].entries()) {
      shapes.push({ kind: "circle", x: cx, y: cy, r, fill: (["c", "b", "c", "b"] as const)[i] ?? "b", opacity: i % 2 === 0 ? 0.7 : 1 });
    }
    shapes.push({ kind: "circle", x: cx, y: cy, r: 7, fill: "ink", opacity: 0.9 });
    for (let i = 0; i < 9; i += 1) {
      shapes.push({ kind: "circle", x: 14 + i * 15, y: round(120 - i * 6 + rand() * 4), r: round(1.5 + i * 0.5), fill: "ink", opacity: 0.6 });
    }
  } else if (template === "compare") {
    shapes.push({ kind: "rect", x: 160, y: 0, w: 160, h: ART_H, fill: "c", opacity: 0.55 });
    shapes.push({ kind: "circle", x: 118, y: 80, r: 58, fill: "b", opacity: 1 });
    shapes.push({ kind: "circle", x: 202, y: 80, r: 58, fill: "ink", opacity: 0.35 });
    shapes.push(...halftone(14, 14, 5, 3, 12, (c, r) => 2.6 - r * 0.7 + (c % 2) * 0.2));
    shapes.push(...halftone(250, 120, 5, 3, 12, (c, r) => 0.6 + r * 0.8 + (c % 2) * 0.2));
  } else {
    const steps = 5;
    for (let i = 0; i < steps; i += 1) {
      const h = 28 + i * 24 + Math.floor(rand() * 6);
      const x = 22 + i * 56;
      shapes.push({ kind: "rect", x, y: ART_H - h, w: 50, h, fill: i % 2 ? "b" : "c", opacity: 0.95 });
      shapes.push({ kind: "circle", x: x + 25, y: ART_H - h - 8, r: 5 + i * 0.6, fill: "ink", opacity: 0.8 });
    }
  }
  return shapes;
}
