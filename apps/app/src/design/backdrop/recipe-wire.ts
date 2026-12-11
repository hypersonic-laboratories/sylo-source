/**
 * The brief and the recipe (./recipe.ts) as they travel to the person's Sylo and back (client protocol rule 1116, `look_recipe_ask` and
 * `look_recipe_result`). The wire carries whole numbers only, so every share goes as thousandths; the small copy goes as its bytes in base64url,
 * apart from the measurements. Pure.
 *
 *   const { brief, picture } = toWire(brief);        // null: the copy is not one the wire takes (too large, or no picture)
 *   const recipe = fromWire(result.recipe);          // back to shares; ./recipe.ts `readRecipe` then reads it by the rules
 */
import { LOOK_PICTURE_MAX_BYTES, type LookBrief, type LookRecipe } from "@sylo/protocol/client/look-recipe";

import type { Brief } from "./recipe";

const milli = (share: number): number => Math.min(1000, Math.max(0, Math.round(share * 1000)));
const span = (range: readonly [number, number]): [number, number] => [milli(range[0]), milli(range[1])];
const hex = (color: string): string => (/^#[0-9A-Fa-f]{6}$/.test(color) ? color.toUpperCase() : "#000000");

export type WirePicture = { mime: "image/jpeg" | "image/png"; data: string };

/** A data address's picture as the wire carries it: its kind and its bytes in base64url. Null when it is no JPEG or PNG data address, or too large. */
export function wirePicture(address: string): WirePicture | null {
  const found = /^data:(image\/jpeg|image\/png);base64,([A-Za-z0-9+/]+=*)$/.exec(address);
  if (found === null) return null;
  const mime = found[1] === "image/png" ? "image/png" : "image/jpeg";
  const data = (found[2] ?? "").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  if (data.length === 0 || Math.floor((data.length * 3) / 4) > LOOK_PICTURE_MAX_BYTES) return null;
  return { mime, data };
}

export function toWire(brief: Brief): { brief: LookBrief; picture: WirePicture } | null {
  const picture = wirePicture(brief.picture);
  if (picture === null) return null;
  const band = (b: Brief["measured"]["whole"]) => ({ mean: milli(b.mean), lo: milli(b.lo), hi: milli(b.hi), color: hex(b.color) });
  return {
    picture,
    brief: {
      v: 1,
      shape: brief.shape,
      size: { width: Math.min(20_000, Math.max(1, Math.round(brief.size.width))), height: Math.min(20_000, Math.max(1, Math.round(brief.size.height))) },
      measured: {
        whole: band(brief.measured.whole),
        top: band(brief.measured.top),
        middle: band(brief.measured.middle),
        bottom: band(brief.measured.bottom),
        busy: milli(brief.measured.busy),
        colors: brief.measured.colors.slice(0, 4).map(hex),
      },
      ranges: {
        blur: span(brief.ranges.blur),
        dark: span(brief.ranges.dark),
        light: brief.ranges.light === null ? null : span(brief.ranges.light),
        grain: span(brief.ranges.grain),
        dither: span(brief.ranges.dither),
        tint: span(brief.ranges.tint),
      },
      now: {
        blur: milli(brief.now.blur),
        dark: milli(brief.now.dark),
        light: brief.now.light === null ? null : milli(brief.now.light),
        grain: milli(brief.now.grain),
        dither: milli(brief.now.dither),
        tint: brief.now.tint === null ? null : { color: hex(brief.now.tint.color), strength: milli(brief.now.tint.strength) },
        focal: { x: milli(brief.now.focal.x), y: milli(brief.now.focal.y) },
      },
      highlight: hex(brief.highlight),
    },
  };
}

/** A recipe off the wire, its thousandths as shares again: still an answer to be read by the rules (./recipe.ts `readRecipe`), not yet a recipe to apply. */
export function fromWire(recipe: LookRecipe): Record<string, unknown> {
  const share = (v: number | undefined) => (v === undefined ? undefined : v / 1000);
  // (each field by its own name, not from a list of names in quotes: the web's icon font check reads a quoted word that is also an icon's name)
  const out: Record<string, unknown> = { v: recipe.v };
  if (recipe.blur !== undefined) out.blur = share(recipe.blur);
  if (recipe.dark !== undefined) out.dark = share(recipe.dark);
  if (recipe.light !== undefined) out.light = share(recipe.light);
  if (recipe.grain !== undefined) out.grain = share(recipe.grain);
  if (recipe.dither !== undefined) out.dither = share(recipe.dither);
  if (recipe.tint === null) out.tint = null;
  else if (recipe.tint !== undefined) out.tint = { color: recipe.tint.color, strength: recipe.tint.strength / 1000 };
  if (recipe.focal !== undefined) out.focal = { x: recipe.focal.x / 1000, y: recipe.focal.y / 1000 };
  if (recipe.note !== undefined) out.note = recipe.note;
  return out;
}
