/**
 * Where a person's picture sits in a window (./PhotoScene.tsx draws it there; ./SkyBackdrop.tsx places a phone's plain image view by the same numbers).
 * No drawing here, so a test reads it.
 */
import { coverScale, type Focal, fit, zoomOf } from "../design/backdrop/fit";
import type { BackdropPhoto } from "../design/backdrop-store";

export type PhotoPlace = { x: number; y: number; width: number; height: number; surround: boolean };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Where the picture sits in a window and how large it is drawn. Not `shaped`: it covers, around its focal point, as far in as the person zoomed. `shaped`: by fit.ts, with `surround`
 * when it does not cover. `density`: the screen's pixels per point.
 */
export function photoPlace(photo: Pick<BackdropPhoto, "width" | "height" | "focal">, width: number, height: number, shaped = false, density = 1): PhotoPlace {
  if (shaped) {
    const at = fit(photo, { width, height }, photo.focal, density);
    return { x: at.x, y: at.y, width: photo.width * at.scale, height: photo.height * at.scale, surround: at.surround };
  }
  const scale = coverScale(photo, { width, height }) * zoomOf(photo.focal);
  const w = photo.width * scale;
  const h = photo.height * scale;
  return {
    x: clamp(width / 2 - photo.focal.x * w, width - w, 0),
    y: clamp(height / 2 - photo.focal.y * h, height - h, 0),
    width: w,
    height: h,
    surround: false,
  };
}

/** The most of the picture's drawn size, along a side it does not cover, that is feathered into the surround at each end; and the most points. */
export const FEATHER = { share: 0.16, most: 140 } as const;

/** How deep the picture's edges are feathered along each axis: nothing along a side it covers. */
export function featherOf(at: PhotoPlace, width: number, height: number): { x: number; y: number } {
  return {
    x: at.width < width - 0.5 ? Math.min(FEATHER.most, at.width * FEATHER.share) : 0,
    y: at.height < height - 0.5 ? Math.min(FEATHER.most, at.height * FEATHER.share) : 0,
  };
}

/**
 * Where the blurred copy sits. Along a side the picture covers, it is the picture's own span, so what is in the picture carries on beside it in line
 * (a horizon stays one horizon across the window, a sun's glow stays over the sun). Along a side it does not cover, it is stretched to the window's
 * span: out of its true shape, which a copy this soft does not show.
 */
export function surroundPlace(at: PhotoPlace, width: number, height: number) {
  const wide = at.width >= width - 0.5;
  const tall = at.height >= height - 0.5;
  return { x: wide ? at.x : 0, y: tall ? at.y : 0, width: wide ? at.width : width, height: tall ? at.height : height };
}

/**
 * How far the picture can be dragged from where `at` has it, each way, in the window's points: nothing along a side it does not cover (it is whole
 * and centred there), and along one it does, until its edge meets the window's.
 */
export function slackOf(at: PhotoPlace, width: number, height: number): { x: readonly [number, number]; y: readonly [number, number] } {
  const wide = at.width > width + 0.5;
  const tall = at.height > height + 0.5;
  return { x: wide ? [width - at.width - at.x, -at.x] : [0, 0], y: tall ? [height - at.height - at.y, -at.y] : [0, 0] };
}

/**
 * The focal point that has the picture `dx`, `dy` from where `at` has it (the editor's drag), held to what covering allows. Along a side the
 * picture does not cover, the point is left as it was: dragging there moves nothing.
 */
export function focalAfter(at: PhotoPlace, focal: Focal, width: number, height: number, dx: number, dy: number): Focal {
  const slack = slackOf(at, width, height);
  const moved = (d: number, range: readonly [number, number]) => clamp(d, range[0], range[1]);
  const x = at.width > width + 0.5 ? clamp((width / 2 - (at.x + moved(dx, slack.x))) / at.width, 0, 1) : focal.x;
  const y = at.height > height + 0.5 ? clamp((height / 2 - (at.y + moved(dy, slack.y))) / at.height, 0, 1) : focal.y;
  return { ...focal, x, y };
}
