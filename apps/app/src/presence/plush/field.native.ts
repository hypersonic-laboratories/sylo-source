/**
 * A plush form, baked once per outline (cached by key): the outline becomes an inflated pillow the
 * shader can light, turn and fur, as two small textures over a square box round it.
 *
 *   const form = formFor('star');                          // a bot's body (its 100-unit box)
 *   const ear = bakeForm('ear:round', path, { res: 48 });  // any part, any size (the animals' rig)
 *   form.box  // { x, y, w }: where the textures sit, in the outline's own units
 *
 *   normals   RGB = the surface normal's x and y (0.5 = flat) and its height (0 at the edge, 1 at the
 *             top); a smooth pillow, so the shader's light has nothing to catch on.
 *   distance  R = the signed distance to the outline (0.5 = on it, darker inside), ±PAD units: the
 *             shader's silhouette and the fur's fringe.
 *
 * The height is the outline's torsion function (∇²u = −1 inside, 0 on the edge; h = √(u/max)): a disc
 * comes out a hemisphere, a lobe a dome, a narrow point a tube, and where two lobes meet it dips
 * softly, never a crease (a distance field would leave ridges along the middle). Solved by SOR on the
 * grid, a few tens of ms once per shape.
 */
import { AlphaType, ColorType, type SkImage, Skia, type SkPath } from "@shopify/react-native-skia";

import { OUTLINES } from "./outlines.native";
import type { ShapeId } from "./shapes";

/** A bot's room round its 100-unit body, in units: the fur's fringe and the silhouette's falloff live here. */
export const PAD = 14;
export const SPAN = 100 + 2 * PAD;

export type Form = {
  normals: SkImage;
  distance: SkImage;
  /** The top's height in units at depth 1 (a disc of radius r: 2r): the shader scales it by depth. */
  zFull: number;
  /** The textures' square, in the outline's units, and the signed distance's range (± units). */
  box: { x: number; y: number; w: number };
  sdPad: number;
  /** Height (0–1) at a point: where a face sits on the surface. */
  heightAt: (x: number, y: number) => number;
};

const cache = new Map<string, Form>();

export function formFor(id: ShapeId): Form {
  return bakeForm(`shape:${id}`, OUTLINES[id], { res: 128, box: { x: -PAD, y: -PAD, w: SPAN } });
}

/**
 * The form of any outline, once per key. `res`: texels across (a big part 96–128, a small one 48);
 * `pad`: room round its bounds (units) for the fringe; `box` pins the square instead.
 */
export function bakeForm(
  key: string,
  outline: SkPath | (() => SkPath),
  opts: { res?: number; pad?: number; box?: { x: number; y: number; w: number } } = {},
): Form {
  const hit = cache.get(key);
  if (hit) return hit;
  const path = typeof outline === "function" ? outline() : outline;
  const res = opts.res ?? 96;
  let box = opts.box;
  if (!box) {
    const b = path.computeTightBounds();
    const pad = opts.pad ?? 6;
    const w = Math.max(b.width, b.height) + 2 * pad;
    box = { x: b.x + b.width / 2 - w / 2, y: b.y + b.height / 2 - w / 2, w };
  }
  const form = bake(path, res, box, opts.pad ?? (opts.box ? PAD : 6));
  cache.set(key, form);
  return form;
}

/** Coverage of the outline per texel (0–1), anti-aliased. */
function rasterise(path: SkPath, N: number, box: { x: number; y: number; w: number }): Float32Array {
  const UNIT = box.w / N;
  const surface = Skia.Surface.Make(N, N);
  const cov = new Float32Array(N * N);
  if (!surface) return cov;
  const canvas = surface.getCanvas();
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setColor(Skia.Color("white"));
  canvas.scale(1 / UNIT, 1 / UNIT);
  canvas.translate(-box.x, -box.y);
  canvas.drawPath(path, paint);
  surface.flush();
  const px = surface.makeImageSnapshot().readPixels(0, 0, { width: N, height: N, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
  if (!px) return cov;
  for (let i = 0; i < N * N; i++) cov[i] = (px[i * 4 + 3] as number) / 255;
  return cov;
}

/** Squared Euclidean distance transform (Felzenszwalb & Huttenlocher), in place over rows then columns. */
function edt(grid: Float64Array, N: number) {
  const f = new Float64Array(N);
  const d = new Float64Array(N);
  const v = new Int32Array(N);
  const z = new Float64Array(N + 1);
  const pass = (get: (i: number) => number, set: (i: number, x: number) => void) => {
    for (let i = 0; i < N; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < N; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < N; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
    for (let i = 0; i < N; i++) set(i, d[i]);
  };
  for (let y = 0; y < N; y++)
    pass(
      (i) => grid[y * N + i],
      (i, x) => (grid[y * N + i] = x),
    );
  for (let x = 0; x < N; x++)
    pass(
      (i) => grid[i * N + x],
      (i, val) => (grid[i * N + x] = val),
    );
}

function bake(path: SkPath, N: number, box: { x: number; y: number; w: number }, sdPad: number): Form {
  const UNIT = box.w / N;
  const cov = rasterise(path, N, box);
  const inside = (i: number) => cov[i] >= 0.5;

  // signed distance (units, + outside): two transforms, nudged by coverage at the edge
  const BIG = 1e12;
  const toOut = new Float64Array(N * N);
  const toIn = new Float64Array(N * N);
  for (let i = 0; i < N * N; i++) {
    toOut[i] = inside(i) ? BIG : 0;
    toIn[i] = inside(i) ? 0 : BIG;
  }
  edt(toOut, N);
  edt(toIn, N);
  const sd = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) {
    const c = cov[i];
    sd[i] = c > 0.02 && c < 0.98 ? 0.5 - c : inside(i) ? -(Math.sqrt(toOut[i]) - 0.5) : Math.sqrt(toIn[i]) - 0.5;
    sd[i] *= UNIT;
  }

  // the torsion function by successive over-relaxation (zero outside), started from the distance
  // field's guess d(2R − d)/4 (exact for a disc), so a few dozen passes smooth it rather than hundreds
  const u = new Float64Array(N * N);
  let dmax = 0;
  for (let i = 0; i < N * N; i++) if (inside(i)) dmax = Math.max(dmax, -sd[i]);
  for (let i = 0; i < N * N; i++) if (inside(i)) u[i] = (Math.max(0, -sd[i]) * (2 * dmax + sd[i])) / 4;
  const h2 = UNIT * UNIT;
  const omega = 1.9;
  const iterations = Math.round(24 + N * 0.6);
  for (let it = 0; it < iterations; it++) {
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const i = y * N + x;
        if (!inside(i)) continue;
        const g = (u[i - 1] + u[i + 1] + u[i - N] + u[i + N] + h2) / 4;
        u[i] += omega * (g - u[i]);
      }
    }
  }
  let umax = 0;
  for (let i = 0; i < N * N; i++) if (u[i] > umax) umax = u[i];
  const h = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) h[i] = umax > 0 ? Math.sqrt(Math.max(0, u[i]) / umax) : 0;
  const zFull = 2 * Math.sqrt(umax);

  // normals from the height at a reference depth (the shader re-lights them; the slope is what counts)
  const zRef = 0.7 * zFull;
  const nrm = new Uint8Array(N * N * 4);
  const dst = new Uint8Array(N * N * 4);
  const at = (x: number, y: number) => h[Math.min(N - 1, Math.max(0, y)) * N + Math.min(N - 1, Math.max(0, x))];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const dx = ((at(x + 1, y) - at(x - 1, y)) * zRef) / (2 * UNIT);
      const dy = ((at(x, y + 1) - at(x, y - 1)) * zRef) / (2 * UNIT);
      const len = Math.hypot(dx, dy, 1);
      nrm[i * 4] = Math.round((-dx / len) * 127.5 + 127.5);
      nrm[i * 4 + 1] = Math.round((-dy / len) * 127.5 + 127.5);
      nrm[i * 4 + 2] = Math.round(h[i] * 255);
      nrm[i * 4 + 3] = 255;
      const s = Math.max(-1, Math.min(1, sd[i] / sdPad));
      dst[i * 4] = Math.round(s * 127.5 + 127.5);
      dst[i * 4 + 1] = 0;
      dst[i * 4 + 2] = 0;
      dst[i * 4 + 3] = 255;
    }
  }
  const info = { width: N, height: N, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque };
  const normals = Skia.Image.MakeImage(info, Skia.Data.fromBytes(nrm), N * 4)!;
  const distance = Skia.Image.MakeImage(info, Skia.Data.fromBytes(dst), N * 4)!;

  const heightAt = (px: number, py: number) => {
    const tx = (px - box.x) / UNIT - 0.5;
    const ty = (py - box.y) / UNIT - 0.5;
    const x0 = Math.floor(tx);
    const y0 = Math.floor(ty);
    const fx = tx - x0;
    const fy = ty - y0;
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  return { normals, distance, zFull, box, sdPad, heightAt };
}
