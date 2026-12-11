// Every sticker's prop, where StickerArt puts it, stays inside its die-cut: sampled along its actual paths (curves and arcs included, the
// stroke's half width added), turned and scaled as drawn, and checked against the shape's own outline. A prop that hangs off a star's
// arm or into a ticket's notch fails here, with the sticker's id.
import { EVERY_STICKER } from "@sylo/protocol/client/stickers";
import { describe, expect, test } from "vitest";

import { artFor, propSpotOn } from "./model";
import { PROPS, type PropPart } from "./props";
import { shapePath } from "./shapes";

type Point = [number, number];

/** The points along an absolute SVG path (M L H V Q A Z, as the shapes and props write them), curves and arcs sampled. */
function sample(d: string, steps = 12): Point[][] {
  const tokens = d.match(/[MLHVQAZ]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const runs: Point[][] = [];
  let run: Point[] = [];
  let at: Point = [0, 0];
  let start: Point = [0, 0];
  let i = 0;
  let command = "";
  const next = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[A-Z]/.test(tokens[i])) command = tokens[i++];
    switch (command) {
      case "M":
        if (run.length) runs.push(run);
        at = [next(), next()];
        start = at;
        run = [at];
        command = "L";
        break;
      case "L":
        at = [next(), next()];
        run.push(at);
        break;
      case "H":
        at = [next(), at[1]];
        run.push(at);
        break;
      case "V":
        at = [at[0], next()];
        run.push(at);
        break;
      case "Q": {
        const [cx, cy, x, y] = [next(), next(), next(), next()];
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          run.push([(1 - t) ** 2 * at[0] + 2 * (1 - t) * t * cx + t * t * x, (1 - t) ** 2 * at[1] + 2 * (1 - t) * t * cy + t * t * y]);
        }
        at = [x, y];
        break;
      }
      case "A": {
        const [rx, ry, rotation, large, sweep, x, y] = [next(), next(), next(), next(), next(), next(), next()];
        run.push(...arc(at, [x, y], rx, ry, rotation, large === 1, sweep === 1, steps * 3));
        at = [x, y];
        break;
      }
      case "Z":
        run.push(start);
        at = start;
        command = "";
        break;
      default:
        throw new Error(`unexpected ${tokens[i]} in ${d}`);
    }
  }
  if (run.length) runs.push(run);
  return runs;
}

/** An SVG arc's points (the spec's endpoint-to-centre conversion, radii scaled up when too small). */
function arc(from: Point, to: Point, rx0: number, ry0: number, degrees: number, large: boolean, sweep: boolean, steps: number): Point[] {
  const phi = (degrees * Math.PI) / 180;
  const [x1, y1] = from;
  const [x2, y2] = to;
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = Math.cos(phi) * dx + Math.sin(phi) * dy;
  const yp = -Math.sin(phi) * dx + Math.cos(phi) * dy;
  let rx = Math.abs(rx0);
  let ry = Math.abs(ry0);
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const sign = large === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  const k = sign * Math.sqrt(Math.max(0, num / (rx * rx * yp * yp + ry * ry * xp * xp)));
  const cxp = (k * rx * yp) / ry;
  const cyp = (-k * ry * xp) / rx;
  const cx = Math.cos(phi) * cxp - Math.sin(phi) * cyp + (x1 + x2) / 2;
  const cy = Math.sin(phi) * cxp + Math.cos(phi) * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = angle(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = angle((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const out: Point[] = [];
  for (let s = 1; s <= steps; s++) {
    const t = t1 + (dt * s) / steps;
    out.push([
      cx + rx * Math.cos(t) * Math.cos(phi) - ry * Math.sin(t) * Math.sin(phi),
      cy + rx * Math.cos(t) * Math.sin(phi) + ry * Math.sin(t) * Math.cos(phi),
    ]);
  }
  return out;
}

/** Whether a point is inside a closed outline (even-odd). */
function inside([x, y]: Point, outline: Point[]): boolean {
  let hit = false;
  for (let a = 0, b = outline.length - 1; a < outline.length; b = a++) {
    const [xa, ya] = outline[a];
    const [xb, yb] = outline[b];
    if (ya > y !== yb > y && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) hit = !hit;
  }
  return hit;
}

/** How far a point is from an outline's nearest edge. */
function distance([x, y]: Point, outline: Point[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let a = 0, b = outline.length - 1; a < outline.length; b = a++) {
    const [xa, ya] = outline[b];
    const [xb, yb] = outline[a];
    const len = (xb - xa) ** 2 + (yb - ya) ** 2;
    const t = len ? Math.max(0, Math.min(1, ((x - xa) * (xb - xa) + (y - ya) * (yb - ya)) / len)) : 0;
    best = Math.min(best, Math.hypot(x - (xa + t * (xb - xa)), y - (ya + t * (yb - ya))));
  }
  return best;
}

/** Where sticker `id`'s prop's ink lands in the 120-unit box (each point with the stroke's half width round it, in box units). */
function propInk(id: string): { point: Point; reach: number }[] {
  const art = artFor(id);
  const spot = propSpotOn(art.pose, art.shape);
  const scale = spot.size / 40;
  const turn = (spot.turn * Math.PI) / 180;
  // as StickerArt draws it: translate(x − size/2, y − size/2) scale(size/40) rotate(turn about 20,20)
  const place = ([x, y]: Point): Point => {
    const rx = 20 + (x - 20) * Math.cos(turn) - (y - 20) * Math.sin(turn);
    const ry = 20 + (x - 20) * Math.sin(turn) + (y - 20) * Math.cos(turn);
    return [spot.x - spot.size / 2 + rx * scale, spot.y - spot.size / 2 + ry * scale];
  };
  const ink: { point: Point; reach: number }[] = [];
  const parts: readonly PropPart[] = PROPS[art.prop].parts;
  for (const part of parts) {
    if ("text" in part) {
      // a bold numeral's box: about 0.62 of its size wide per character, its cap height above the baseline
      const half = (part.size * 0.62 * part.text.length) / 2;
      for (const corner of [
        [part.x - half, part.y],
        [part.x + half, part.y],
        [part.x - half, part.y - part.size * 0.72],
        [part.x + half, part.y - part.size * 0.72],
      ] as Point[])
        ink.push({ point: place(corner), reach: 0 });
      continue;
    }
    const reach = part.stroke ? ((part.width ?? 1.8) / 2) * scale : 0;
    for (const run of sample(part.d)) for (const point of run) ink.push({ point: place(point), reach });
  }
  return ink;
}

describe("every sticker's prop stays on its sticker", () => {
  test("its ink, stroke and all, is inside the die-cut shape (never off a star's arm or in a ticket's notch)", () => {
    const off: string[] = [];
    for (const { id } of EVERY_STICKER) {
      const outline = sample(shapePath(artFor(id).shape).d, 24)[0];
      for (const { point, reach } of propInk(id)) {
        // half a unit clear of the outline, so antialiasing never touches the rim
        if (!inside(point, outline) || distance(point, outline) < reach + 0.5) {
          off.push(`${id} at ${point.map((n) => n.toFixed(1)).join(",")}`);
          break;
        }
      }
    }
    expect(off).toEqual([]);
  });

  test("the sampler is right about a shape it can check by hand", () => {
    const square = sample("M10 10 H110 V110 H10 Z")[0];
    expect(inside([60, 60], square)).toBe(true);
    expect(inside([5, 60], square)).toBe(false);
    expect(distance([60, 60], square)).toBeCloseTo(50);
    const circle = sample("M60 8 A52 52 0 1 1 60 112 A52 52 0 1 1 60 8 Z", 24)[0];
    expect(inside([60, 60], circle)).toBe(true);
    expect(inside([12, 12], circle)).toBe(false);
    expect(inside([111, 60], circle)).toBe(true);
    expect(inside([113, 60], circle)).toBe(false);
  });
});
