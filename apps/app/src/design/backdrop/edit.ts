/**
 * The editor's model: what a person asks of their picture, and what they get. Pure: no screen, no files. The screen (features/settings/background)
 * moves sliders; this holds every one of them to the picture's floors, so nothing the editor can produce reads worse than the app's own suggestion.
 *
 *   let wants = wantsOf(photo);                    // from the picture as it is now: a value at its floor is "the app's own"
 *   wants = { ...wants, tint: { color, strength: 0.2 }, dim: { ...wants.dim, dark: 0.7 } };
 *   const got = edited(small, wants);              // planned again for their tint, softening, grain and dithering; their Dim never under the floor
 *   const next = recordAfter(photo, got, wants, { uri });   // the record to keep and draw
 *
 * `small`: the picture's small measured copy (./import.ts `smallOf`), the same one its first plan was made on.
 */
import type { BackdropPhoto } from "../backdrop-store";

import { LIGHT_CAP, type Look, MAX_DIM, MAX_GRAIN, MAX_TINT, type Strictness, type Tint, type Treatment } from "./derive";
import { type Focal, zoomOf } from "./fit";
import type { Pixels } from "./measure";
import { MOST_BLUR, type Plan, plan } from "./plan";
import { recordOf } from "./record";

export type Wants = {
  /** The point kept in view. */
  focal: Focal;
  tint: Tint | null;
  /** The softening asked for; null: the app's own (the least this picture gets). */
  blur: number | null;
  /** The veil asked for, each look; null: the app's own (the least that reads). */
  dim: Record<Look, number | null>;
  grain: number;
  dither: number;
};

/** The app's own suggestion: what Reset puts back. The focal point is the person's framing, not a treatment, and Reset leaves it. */
export function suggested(focal: Focal = { x: 0.5, y: 0.5 }): Wants {
  return { focal, tint: null, blur: null, dim: { dark: null, light: null }, grain: 0, dither: 0 };
}

/** A focal point inside the rules: the point inside the picture, and its zoom (kept only where the person zoomed in). */
export function pointOf(focal: Focal): Focal {
  const within = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
  const zoom = zoomOf(focal);
  return { x: within(focal.x), y: within(focal.y), ...(zoom > 1.0005 ? { zoom } : {}) };
}

/** Near enough the same to be the same slider position. */
const same = (a: number, b: number) => Math.abs(a - b) < 0.0005;

/** What a picture's record says its person asked for. A value sitting on its floor is taken as the app's own, so it follows the floor when that moves. */
export function wantsOf(photo: BackdropPhoto): Wants {
  const floor = photo.floor;
  return {
    focal: pointOf(photo.focal),
    tint: photo.tint && photo.tint.strength > 0 ? { color: photo.tint.color, strength: Math.min(MAX_TINT, photo.tint.strength) } : null,
    blur: floor === undefined || same(photo.dark.blur, floor.blur) ? null : photo.dark.blur,
    dim: {
      dark: floor === undefined || same(photo.dark.dim, floor.dark) ? null : photo.dark.dim,
      light: floor === undefined || photo.light === null || floor.light === null || same(photo.light.dim, floor.light) ? null : photo.light.dim,
    },
    grain: Math.min(MAX_GRAIN, Math.max(0, photo.grain ?? 0)),
    dither: Math.min(1, Math.max(0, photo.dither ?? 0)),
  };
}

export type Edited = {
  /** The floors for what was asked (their tint, softening, grain and dithering). */
  plan: Plan;
  dark: Treatment;
  /** Null: this picture, treated this way, has no light look. */
  light: Treatment | null;
  /** The range each slider has now: its floor and the most there is. */
  range: { blur: [number, number]; dark: [number, number]; light: [number, number] | null };
  /** Which of their asks were held at a floor (the editor says "Kept readable" there). */
  held: { blur: boolean; dark: boolean; light: boolean };
};

/**
 * What a person gets for what they ask. Every number is inside the rules whatever `wants` holds (it may come from anywhere). `mid`: a middling copy
 * of the whole picture, which every real picture has (./plan.ts `mid`): the floors are worked out on the softening as it is shown, and for a picture
 * the person zoomed in on they answer for the part the zoom shows too.
 */
export function edited(small: Pixels, wants: Wants, strict: Strictness = "normal", mid?: Pixels): Edited {
  const tint = wants.tint !== null && wants.tint.strength > 0 ? { color: wants.tint.color, strength: Math.min(MAX_TINT, wants.tint.strength) } : null;
  const p = plan(small, {
    tint,
    grain: wants.grain,
    dither: wants.dither,
    strict,
    ...(wants.blur !== null && Number.isFinite(wants.blur) ? { blur: wants.blur } : {}),
    ...(mid !== undefined ? { mid, focal: pointOf(wants.focal) } : {}),
  });
  const ask = (wanted: number | null, floor: number, most: number) =>
    wanted !== null && Number.isFinite(wanted) ? Math.min(most, Math.max(floor, wanted)) : floor;
  const dark: Treatment = { ...p.dark, dim: ask(wants.dim.dark, p.dark.dim, MAX_DIM) };
  const light: Treatment | null = p.light === null ? null : { ...p.light, dim: ask(wants.dim.light, p.light.dim, LIGHT_CAP) };
  const under = (wanted: number | null, floor: number) => wanted !== null && Number.isFinite(wanted) && wanted < floor - 0.0005;
  return {
    plan: p,
    dark,
    light,
    range: { blur: [p.blurFloor, MOST_BLUR], dark: [p.dark.dim, MAX_DIM], light: p.light === null ? null : [p.light.dim, LIGHT_CAP] },
    held: { blur: under(wants.blur, p.blurFloor), dark: under(wants.dim.dark, p.dark.dim), light: p.light !== null && under(wants.dim.light, p.light.dim) },
  };
}

/** Whether what is shown must be made again: the softening or the dithering baked into the file changed. */
export function needsBake(before: BackdropPhoto, got: Edited, wants: Wants): boolean {
  return !same(before.dark.blur, got.dark.blur) || !same(before.dither ?? 0, wants.dither);
}

/**
 * The record after an edit. `files.uri`: the picture as it is shown now (made again where `needsBake`, else the one it had). Everything else of the
 * picture (its size, its original, its blurred surround) is as it was.
 */
export function recordAfter(before: BackdropPhoto, got: Edited, wants: Wants, files: { uri: string }): BackdropPhoto {
  const tint = wants.tint !== null && wants.tint.strength > 0 ? { color: wants.tint.color, strength: Math.min(MAX_TINT, wants.tint.strength) } : null;
  const next = recordOf({
    uri: files.uri,
    original: before.original,
    surround: before.surround,
    stored: { width: before.width, height: before.height },
    plan: got.plan,
    focal: pointOf(wants.focal),
    ...(before.thumb !== undefined ? { thumb: before.thumb } : {}),
    chosen: {
      tint,
      grain: Math.min(MAX_GRAIN, Math.max(0, wants.grain)),
      dither: Math.min(1, Math.max(0, wants.dither)),
      dark: got.dark,
      light: got.light,
    },
  });
  // the picture's own colour stands in for it before it is read: the picture has not changed, so neither has that
  return { ...next, ground: before.ground, ...(before.id !== undefined ? { id: before.id } : {}) };
}
