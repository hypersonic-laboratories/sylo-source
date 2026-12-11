/**
 * The backgrounds a device keeps: the one in use and the three before it (only the last four backgrounds used are shown). The
 * records and their rules, with no disk and no keys in them (./keeper.ts puts them on a shelf, sealed).
 *
 *   const { list, dropped } = withAdded(list, record);   // newest first, four at most; `dropped`: the ones whose files go
 *   const list = readKept(JSON.parse(text));             // what was kept, repaired: never trusted as it lies
 *
 * A record is everything about a picture but its two files: its size, where the person looks in it, its treatment for each look, the colours a
 * fade takes from it, and its small blurred copy. `readKept` is how any kept list comes back in: a record that is not one is dropped, and a
 * number outside what the rules allow (a dim past the most there is, a softening past the most a person may ask for) is brought back inside it,
 * so nothing that lay on a disk can make the app draw what ./derive.ts would not.
 */
import type { BackdropPhoto, BandColors, Floors } from "../backdrop-store";

import { LIGHT_CAP, type Look, MAX_DIM, MAX_GRAIN, MAX_TINT, type Tint, type Treatment } from "./derive";
import { MOST_ZOOM } from "./fit";
import { MOST_BLUR } from "./plan";

/** The one in use and the three before it. */
export const MOST_KEPT = 4;
/** The most a record's small blurred copy may be, as text: a 64-pixel PNG is a tenth of this. */
const MOST_SURROUND = 200_000;

export type Kept = Omit<BackdropPhoto, "uri" | "original"> & {
  id: string;
  /** When it was chosen (ms). */
  at: number;
  /** A softened copy is kept apart from the tidy original (a picture that needed no softening is shown from its original). */
  soft: boolean;
  /** How many times its shown copy was made again in the editor: each one is a file of its own name, so a list and a file never disagree. */
  rev?: number;
};

export type KeptList = {
  /** The one in use, or null: none of them is (the background is something else, or nothing). */
  current: string | null;
  /** Newest first. */
  items: Kept[];
  /**
   * The one shown instead while the device is in its dark mode and the app follows the device ("a day picture and a night picture"); absent or
   * null: the one in use is shown in both. One of `items`, never an extra: the last four are still four.
   */
  dark?: string | null;
};

/** Which of the two a picture is kept as: the one in use, or the one for the device's dark mode. */
export type KeptAs = "current" | "dark";

export const NOTHING_KEPT: KeptList = { current: null, items: [] };

/** What is known of the picture in use before its file can be read (the keys come a moment after launch): colours and numbers, never the picture. */
export type Hint = Pick<Kept, "width" | "height" | "ground" | "dark" | "light" | "colors" | "tint">;

const ID = /^[a-z0-9]{6,32}$/;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function readTreatment(raw: unknown, look: Look): Treatment | null {
  if (!isObject(raw) || !finite(raw.dim) || !finite(raw.blur)) return null;
  // a light look past the limit is no light look: the picture keeps its dark one
  if (look === "light" && raw.dim > LIGHT_CAP) return null;
  return { look, dim: clamp(raw.dim, 0, MAX_DIM), blur: clamp(raw.blur, 0, MOST_BLUR) };
}

function readBands(raw: unknown): BandColors | null {
  if (!isObject(raw)) return null;
  const { top, middle, bottom } = raw;
  if (typeof top !== "string" || typeof middle !== "string" || typeof bottom !== "string") return null;
  if (!HEX.test(top) || !HEX.test(middle) || !HEX.test(bottom)) return null;
  return { top, middle, bottom };
}

function readTint(raw: unknown): Tint | null {
  if (!isObject(raw) || typeof raw.color !== "string" || !HEX.test(raw.color) || !finite(raw.strength)) return null;
  const strength = clamp(raw.strength, 0, MAX_TINT);
  return strength > 0 ? { color: raw.color, strength } : null;
}

/** The floors a record was planned to: read where they are whole, and then nothing in the record may be under them. */
function readFloors(raw: unknown): Floors | null {
  if (!isObject(raw) || !finite(raw.blur) || !finite(raw.dark)) return null;
  const light = finite(raw.light) && raw.light <= LIGHT_CAP ? clamp(raw.light, 0, LIGHT_CAP) : null;
  const dark = clamp(raw.dark, 0, MAX_DIM);
  // the stricter floors, where they were kept: never under the plain ones
  const more = finite(raw.darkMore)
    ? {
        darkMore: Math.max(dark, clamp(raw.darkMore, 0, MAX_DIM)),
        lightMore: light !== null && finite(raw.lightMore) && raw.lightMore <= LIGHT_CAP ? Math.max(light, clamp(raw.lightMore, 0, LIGHT_CAP)) : null,
      }
    : {};
  return { blur: clamp(raw.blur, 0, MOST_BLUR), dark, light, ...more };
}

export function readHint(raw: unknown): Hint | null {
  if (!isObject(raw)) return null;
  const { width, height, ground, colors } = raw;
  if (!finite(width) || !finite(height) || width < 1 || height < 1 || width > 20_000 || height > 20_000) return null;
  if (typeof ground !== "string" || !HEX.test(ground)) return null;
  const dark = readTreatment(raw.dark, "dark");
  if (dark === null) return null;
  const light = readTreatment(raw.light, "light");
  if (!isObject(colors)) return null;
  const tint = readTint(raw.tint);
  const darkBands = readBands(colors.dark);
  if (darkBands === null) return null;
  return {
    width: Math.round(width),
    height: Math.round(height),
    ground,
    dark,
    light,
    colors: { dark: darkBands, light: (light !== null ? readBands(colors.light) : null) ?? darkBands },
    ...(tint !== null ? { tint } : {}),
  };
}

function readRecord(raw: unknown): Kept | null {
  const hint = readHint(raw);
  if (hint === null || !isObject(raw)) return null;
  const { id, at, surround, focal, thumb } = raw;
  if (typeof id !== "string" || !ID.test(id) || !finite(at)) return null;
  if (typeof surround !== "string" || !surround.startsWith("data:image/png;base64,") || surround.length > MOST_SURROUND) return null;
  // a zoom is kept only where it is one (more than none, and never past the most there is)
  const zoom = isObject(focal) && finite(focal.zoom) && focal.zoom > 1.0005 ? { zoom: Math.min(MOST_ZOOM, focal.zoom) } : {};
  const point = isObject(focal) && finite(focal.x) && finite(focal.y) ? { x: clamp(focal.x, 0, 1), y: clamp(focal.y, 0, 1), ...zoom } : { x: 0.5, y: 0.5 };
  const floor = readFloors(raw.floor);
  // a veil or a softening under the floor it was planned to is brought up to it; a light look the floors do not have is none
  const dark = floor === null ? hint.dark : { ...hint.dark, dim: Math.max(hint.dark.dim, floor.dark), blur: Math.max(hint.dark.blur, floor.blur) };
  const light =
    hint.light === null || floor === null
      ? hint.light
      : floor.light === null
        ? null
        : { ...hint.light, dim: Math.max(hint.light.dim, floor.light), blur: Math.max(hint.light.blur, floor.blur) };
  return {
    ...hint,
    dark,
    light,
    colors: light === null ? { dark: hint.colors.dark, light: hint.colors.dark } : hint.colors,
    id,
    at,
    surround,
    focal: point,
    soft: raw.soft === true,
    ...(finite(raw.grain) && raw.grain > 0 ? { grain: clamp(raw.grain, 0, MAX_GRAIN) } : {}),
    ...(finite(raw.dither) && raw.dither > 0 ? { dither: clamp(raw.dither, 0, 1) } : {}),
    ...(floor !== null ? { floor } : {}),
    ...(typeof thumb === "string" && thumb.startsWith("data:image/png;base64,") && thumb.length <= MOST_SURROUND ? { thumb } : {}),
    ...(finite(raw.rev) && raw.rev >= 1 && raw.rev < 1_000_000 ? { rev: Math.floor(raw.rev) } : {}),
  };
}

/** A kept list as it comes back from a disk: every record read by the rules, four at most, no id twice, and the one in use among them or none. */
export function readKept(raw: unknown): KeptList {
  if (!isObject(raw) || !Array.isArray(raw.items)) return NOTHING_KEPT;
  const items: Kept[] = [];
  for (const one of raw.items) {
    const record = readRecord(one);
    if (record !== null && !items.some((it) => it.id === record.id) && items.length < MOST_KEPT) items.push(record);
  }
  const current = typeof raw.current === "string" && items.some((it) => it.id === raw.current) ? raw.current : null;
  // the picture for dark is one of the kept ones or it is none; with no picture in use there is nothing for it to stand in for
  const dark = current !== null && typeof raw.dark === "string" && items.some((it) => it.id === raw.dark) ? raw.dark : null;
  return { current, items, ...(dark !== null ? { dark } : {}) };
}

/** The list's picture for dark, where it has one that is there. */
const darkOf = (list: KeptList): string | null => (typeof list.dark === "string" && list.items.some((it) => it.id === list.dark) ? list.dark : null);

/**
 * `record` added, as the one in use or as the one for dark: first in the list, and the list held to four. `dropped`: the records that went, the
 * ones used longest ago, but never the one in use nor the one for dark (a person adding a fifth does not lose what is on their screen at night).
 */
export function withAdded(list: KeptList, record: Kept, as: KeptAs = "current"): { list: KeptList; dropped: Kept[] } {
  const items = [record, ...list.items.filter((it) => it.id !== record.id)];
  // a picture for dark stands in for the one in use: with none in use it is simply the one in use
  const forDark = as === "dark" && list.current !== null;
  const current = forDark ? list.current : record.id;
  const dark = forDark ? record.id : darkOf(list);
  const dropped: Kept[] = [];
  while (items.length > MOST_KEPT) {
    let at = items.length - 1;
    while (at > 0 && (items[at]?.id === current || items[at]?.id === dark)) at -= 1;
    dropped.push(...items.splice(at, 1));
  }
  return { list: { current, items, ...(dark !== null && dark !== current ? { dark } : {}) }, dropped };
}

/**
 * `id` as the one in use (null: none is). Choosing one again makes it the newest, as using it is what "recent" means: it moves to the front, so
 * the one that falls off when a fifth is added is the one used longest ago.
 */
export function withCurrent(list: KeptList, id: string | null): KeptList {
  if (id === null) return { current: null, items: list.items };
  const chosen = list.items.find((it) => it.id === id);
  if (chosen === undefined) return list;
  const dark = darkOf(list);
  return { current: id, items: [chosen, ...list.items.filter((it) => it.id !== id)], ...(dark !== null ? { dark } : {}) };
}

/**
 * `id` as the picture for dark (null: none, the one in use is shown in both). The list as it was where `id` is not kept, or there is no picture in
 * use for it to stand in for.
 */
export function withDark(list: KeptList, id: string | null): KeptList {
  if (id === null) return { current: list.current, items: list.items };
  if (list.current === null || !list.items.some((it) => it.id === id)) return list;
  return { current: list.current, items: list.items, dark: id };
}

/** The list without `id`. If it was the one in use, none is. */
export function withRemoved(list: KeptList, id: string): KeptList {
  const current = list.current === id ? null : list.current;
  const dark = darkOf(list);
  // the picture for dark goes with itself, and with the one it stood in for
  return { current, items: list.items.filter((it) => it.id !== id), ...(dark !== null && dark !== id && current !== null ? { dark } : {}) };
}

export function hintOf(record: Hint): Hint {
  const { width, height, ground, dark, light, colors, tint } = record;
  return { width, height, ground, dark, light, colors, ...(tint ? { tint } : {}) };
}
