/**
 * A planned picture as the record the app draws from (../backdrop-store.ts `BackdropPhoto`): its two files, its size, its treatment for each look,
 * and the colours a fade takes from it before it is drawn as the picture itself. One place, so a person's own picture (./import.ts) and a
 * developer's test picture (dev/backdrop-scenes.ts) are made into a background the same way.
 */
import type { BackdropPhoto, BandColors } from "../backdrop-store";
import { parseColor, rgbToHex } from "../color";

import { LIGHT_CAP, type Look, MAX_DIM, type Tint, type Treatment, veiled } from "./derive";
import type { Focal, Size } from "./fit";
import type { Plan } from "./plan";

/** A band's colour under a look's veil. The band was measured with the tint already in it (./plan.ts), so only the look's own veil is laid here. */
function under(color: string, dim: number, look: Look): string {
  const { rgb } = parseColor(color);
  return rgbToHex([veiled(rgb[0], dim, look), veiled(rgb[1], dim, look), veiled(rgb[2], dim, look)]);
}

function bands(p: Plan, look: Look, dim: number): BandColors {
  return {
    top: under(p.stats[look].top.color, dim, look),
    middle: under(p.stats[look].middle.color, dim, look),
    bottom: under(p.stats[look].bottom.color, dim, look),
  };
}

/** What a person chose in the editor, laid over the plan: their tint, grain and dithering, and their own Dim for each look (never under the plan's). */
export type Chosen = { tint?: Tint | null; grain?: number; dither?: number; dark?: Treatment; light?: Treatment | null };

/**
 * `uri`: the picture as it is shown, its softening already in it (the veil is drawn over it, so both looks share the file). `surround`: its small,
 * heavily blurred copy. `stored`: the size it stands for as a kept picture, which a window's fitting holds its enlargement to.
 */
export function recordOf(made: {
  uri: string;
  original?: string;
  surround: string;
  stored: Size;
  plan: Plan;
  focal?: Focal;
  chosen?: Chosen;
  /** A small copy of it for a page that lists backgrounds. */
  thumb?: string;
}): BackdropPhoto {
  const p = made.plan;
  const chosen = made.chosen ?? {};
  // a person's Dim, held to the plan's floor here as well: no caller can hand in less
  const darkT: Treatment = { ...p.dark, dim: Math.min(MAX_DIM, Math.max(p.dark.dim, chosen.dark?.dim ?? 0)) };
  // a light look is never washed past the limit, by the app or by a person: past it the picture is gone
  const lightT: Treatment | null = p.light === null ? null : { ...p.light, dim: Math.min(LIGHT_CAP, Math.max(p.light.dim, chosen.light?.dim ?? 0)) };
  const dark = bands(p, "dark", darkT.dim);
  const edited = made.chosen !== undefined;
  return {
    uri: made.uri,
    original: made.original ?? made.uri,
    ground: p.stats.dark.whole.color,
    surround: made.surround,
    width: made.stored.width,
    height: made.stored.height,
    focal: made.focal ?? { x: 0.5, y: 0.5 },
    dark: darkT,
    light: lightT,
    colors: { dark, light: lightT !== null ? bands(p, "light", lightT.dim) : dark },
    floor: { blur: p.blurFloor, dark: p.dark.dim, light: p.light?.dim ?? null, darkMore: p.more.dark, lightMore: p.light === null ? null : p.more.light },
    ...(made.thumb !== undefined ? { thumb: made.thumb } : {}),
    ...(edited && chosen.tint ? { tint: chosen.tint } : {}),
    ...(edited && (chosen.grain ?? 0) > 0 ? { grain: chosen.grain } : {}),
    ...(edited && (chosen.dither ?? 0) > 0 ? { dither: chosen.dither } : {}),
  };
}
