/**
 * Dev-only: a built-in picture as the app's background, so a picture behind the app can be looked at (and the fades, the bars and the glass over it
 * judged) before choosing one is built. Six scenes painted in code, each a hard case; nothing is committed as an image and nothing here ships to a
 * person (app/_layout.tsx loads it through ./backdrop-fixture.ts under `__DEV__` only).
 *
 *   scenes: sunset · night · snow · forest · split · stripes      (./backdrop-fixture.ts reads which one a developer asked for)
 *
 * No React Native here, so the scenes and their plans are tested as they are.
 */

import { SURROUND_BLUR } from "@/design/backdrop/import";
import type { Pixels } from "@/design/backdrop/measure";
import { picture } from "@/design/backdrop/pictures";
import { plan } from "@/design/backdrop/plan";
import { pngDataUri } from "@/design/backdrop/png";
import { recordOf } from "@/design/backdrop/record";
import { softened } from "@/design/backdrop/treat";
import type { BackdropPhoto } from "@/design/backdrop-store";

type Rgb = readonly [number, number, number];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/** A scene: the colour at a point, each coordinate 0 to 1 from the top-left. */
type Scene = (u: number, v: number) => Rgb;

export const SCENES: Record<string, Scene> = {
  // a low sun: violet above, orange at the horizon, a white-hot disc, a dark shore
  sunset: (u, v) => {
    const sky = v < 0.62 ? mix([58, 34, 110], [250, 140, 60], clamp01(v / 0.62) ** 1.6) : mix([40, 30, 60], [14, 12, 26], clamp01((v - 0.62) / 0.38));
    const sun = Math.hypot((u - 0.62) * 1.0, (v - 0.55) * 1.9);
    return sun < 0.09 ? [255, 250, 230] : sun < 0.2 && v < 0.62 ? mix([255, 220, 150], sky, clamp01((sun - 0.09) / 0.11)) : sky;
  },
  // a street at night: near black, a few lamps
  night: (u, v) => {
    const base = mix([8, 10, 24], [20, 22, 40], v);
    const lamps: readonly (readonly [number, number])[] = [
      [0.2, 0.3],
      [0.7, 0.22],
      [0.5, 0.68],
      [0.85, 0.8],
    ];
    for (const [x, y] of lamps) {
      const d = Math.hypot(u - x, (v - y) * 2);
      if (d < 0.035) return [255, 244, 214];
      if (d < 0.12) return mix([255, 214, 140], base, clamp01((d - 0.035) / 0.085));
    }
    return base;
  },
  // snow under an overcast sky: pale everywhere, one dark tree
  snow: (u, v) => {
    const ground = mix([232, 236, 244], [248, 249, 252], v);
    return Math.abs(u - 0.3) < 0.02 && v > 0.35 && v < 0.75 ? [40, 44, 52] : ground;
  },
  // leaves: greens in soft patches, a little light through them
  forest: (u, v) => {
    const n = Math.sin(u * 19 + Math.sin(v * 13) * 2) * Math.cos(v * 23 + Math.sin(u * 11) * 2);
    const leaf = mix([18, 52, 30], [70, 132, 60], clamp01(0.5 + n * 0.5));
    return n > 0.82 ? mix(leaf, [230, 240, 180], 0.7) : leaf;
  },
  // a light sky over dark ground, cut hard across the middle
  split: (_, v) => (v < 0.5 ? mix([150, 200, 250], [226, 238, 252], v * 2) : mix([28, 34, 30], [12, 14, 12], (v - 0.5) * 2)),
  // the busiest thing there is: hard stripes of strong colours
  stripes: (u, v) => {
    const k = Math.floor((u + v * 0.6) * 22) % 4;
    return k === 0 ? [240, 60, 70] : k === 1 ? [250, 250, 250] : k === 2 ? [30, 60, 210] : [16, 16, 20];
  },
};

/** The two shapes a scene is painted in: a phone's (1 by 2) and a computer screen's (16 by 9), each with the size it stands for as a stored picture. */
export const SHAPES = { phone: { across: 1, down: 2, stored: 1290 }, wide: { across: 16, down: 9, stored: 2560 } } as const;
export type Shape = keyof typeof SHAPES;

/** A scene's pixels, `width` across, in a shape. */
export function scenePixels(name: string, width: number, shape: Shape = "phone"): Pixels | null {
  const scene = SCENES[name];
  if (!scene) return null;
  const height = Math.round((width * SHAPES[shape].down) / SHAPES[shape].across);
  return picture((x, y) => scene((x + 0.5) / width, (y + 0.5) / height), width, height);
}

/**
 * A scene as the picture behind the app: shown from a small PNG (the image view smooths it), planned from a smaller copy, as a person's own will be.
 * `name`: a scene, or a scene and "-wide" for the computer-screen shape ("sunset-wide"). Its size is the one it stands for as a stored picture, so
 * the window fitting treats it as a real one.
 */
export function fixturePhoto(name: string): BackdropPhoto | null {
  const shape: Shape = name.endsWith("-wide") ? "wide" : "phone";
  const scene = shape === "wide" ? name.slice(0, -"-wide".length) : name;
  const shown = scenePixels(scene, shape === "wide" ? 192 : 96, shape);
  const small = scenePixels(scene, 32, shape);
  if (shown === null || small === null) return null;
  const p = plan(small);
  const stored = SHAPES[shape].stored;
  return recordOf({
    // the softening is baked into what is shown, as it is for a person's own picture (the veil is drawn over it, so both looks share the file)
    uri: pngDataUri(softened(shown, p.dark.blur)),
    // the surround: the small copy, blurred until only its colours are left
    surround: pngDataUri(softened(small, SURROUND_BLUR)),
    stored: { width: stored, height: Math.round((stored * SHAPES[shape].down) / SHAPES[shape].across) },
    plan: p,
  });
}
