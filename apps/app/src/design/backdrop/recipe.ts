/**
 * "Let Sylo enhance this": what the device sends to the person's Sylo about a picture, and what it takes back. Pure: no screen, no network.
 *
 *   const brief = briefOf(photo, small, got, wants, { highlight, shape: "phone", picture });   // numbers, colours and a small copy to look at
 *   const recipe = readRecipe(answer);                                              // null: not a recipe; else every number inside the rules
 *   editor.apply(recipe);                                                           // and then through the floors, as a finger's values are (./edit.ts)
 *
 * A "Let Sylo Enhance This" button: the builder given more to work with than the sliders show. What comes back is a RECIPE
 * (numbers and colours), never a finished picture, so nothing Sylo answers can make the app hard to read: the device reads it by the rules here and
 * then holds it to the picture's own floors, exactly as it holds a person's sliders.
 *
 * What Sylo is sent (a background may leave the device): the picture's measurements and a small copy of it to
 * look at (`LOOK_LONG` on its long side, re-encoded, so nothing the camera wrote into the file goes with it), when the button is pressed. The button
 * says so. Nothing is sent before the press, and the kept picture itself stays sealed on the device.
 *
 * Versioned (`v`), every field optional: the same recipe is where more of the look can go later (the highlight colour, surfaces, type), and an
 * older app reads a newer recipe by taking the fields it knows.
 */
import type { BackdropPhoto } from "../backdrop-store";

import { LIGHT_CAP, MAX_DIM, MAX_GRAIN, MAX_TINT } from "./derive";
import type { Edited, Wants } from "./edit";
import type { Focal } from "./fit";
import { measure, type Pixels } from "./measure";
import { MOST_BLUR } from "./plan";
import { pngDataUri } from "./png";

export const RECIPE_VERSION = 1;
/** The long side of the copy Sylo is given to look at: enough to see what the picture is of, a few tens of kilobytes as a JPEG. */
export const LOOK_LONG = 512;

/** Values for the editor, each optional: what is left out stays as it is. */
export type Recipe = {
  v?: number;
  /** The softening, as a share of the picture's shorter side (0 to `MOST_BLUR`). */
  blur?: number;
  /** The veil for the dark look and for the light one (0 to 1; the device holds each to its floor). */
  dark?: number;
  light?: number;
  grain?: number;
  dither?: number;
  /** A wash of any colour (the sliders offer only the picture's own and the highlight colour); null: none. */
  tint?: { color: string; strength: number } | null;
  /** The point of the picture kept in view, each 0 to 1 from its top-left. */
  focal?: Focal;
  /** A few words on what was done, for the editor to show. */
  note?: string;
};

const HEX = /^#[0-9A-Fa-f]{6}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** The most words of a note that are kept: it is shown on one line under the button. */
const MOST_NOTE = 120;

/** Marks that turn a line's direction or hide in it (the bidirectional controls, the zero-width space, the byte-order mark): a note is plain words. */
const HIDDEN = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

/**
 * An answer read as a recipe: null when it is not one (not an object, a version this app does not know, or nothing in it this app can use). Every
 * number is brought inside the most there is; a colour that is not a plain hex colour is no tint. It may come as JSON text (a model's answer), with
 * or without a fence round it.
 */
export function readRecipe(answer: unknown): Recipe | null {
  let raw = answer;
  if (typeof raw === "string") {
    const text = raw.trim();
    const from = text.indexOf("{");
    const to = text.lastIndexOf("}");
    if (from < 0 || to <= from) return null;
    try {
      raw = JSON.parse(text.slice(from, to + 1));
    } catch {
      return null;
    }
  }
  if (!isObject(raw)) return null;
  if (raw.v !== undefined && raw.v !== RECIPE_VERSION) return null;
  const out: Recipe = { v: RECIPE_VERSION };
  if (finite(raw.blur)) out.blur = clamp(raw.blur, 0, MOST_BLUR);
  if (finite(raw.dark)) out.dark = clamp(raw.dark, 0, MAX_DIM);
  if (finite(raw.light)) out.light = clamp(raw.light, 0, LIGHT_CAP);
  if (finite(raw.grain)) out.grain = clamp(raw.grain, 0, MAX_GRAIN);
  if (finite(raw.dither)) out.dither = clamp(raw.dither, 0, 1);
  if (raw.tint === null) out.tint = null;
  else if (isObject(raw.tint) && typeof raw.tint.color === "string" && HEX.test(raw.tint.color) && finite(raw.tint.strength)) {
    const strength = clamp(raw.tint.strength, 0, MAX_TINT);
    out.tint = strength > 0 ? { color: raw.tint.color.toUpperCase(), strength } : null;
  }
  if (isObject(raw.focal) && finite(raw.focal.x) && finite(raw.focal.y)) out.focal = { x: clamp(raw.focal.x, 0, 1), y: clamp(raw.focal.y, 0, 1) };
  if (typeof raw.note === "string") {
    // one line of plain words: no markup, no new lines, no control characters
    const plain = Array.from(raw.note, (ch) =>
      ch.charCodeAt(0) < 32 || (ch.charCodeAt(0) >= 127 && ch.charCodeAt(0) < 160) || ch === "<" || ch === ">" ? " " : ch,
    ).join("");
    // cut by whole characters (a cut through the middle of one leaves half a character), and without the marks that turn a line's direction or hide in it
    const note = Array.from(plain.replace(HIDDEN, "").replace(/\s+/g, " ").trim()).slice(0, MOST_NOTE).join("").trim();
    if (note.length > 0) out.note = note;
  }
  // a version and nothing else is no recipe
  return Object.keys(out).length > 1 ? out : null;
}

/** What Sylo is sent about a picture. Numbers, colours and one small copy of it; no file, no address, no name. */
export type Brief = {
  v: number;
  /** A phone's screen or a computer's window: what the picture is behind. */
  shape: "phone" | "wide";
  /** The kept picture's size in pixels (its shape; nothing of its content). */
  size: { width: number; height: number };
  /** The picture measured as it is, with no tint: how light and dark its parts get, how busy it is, its own colours. */
  measured: {
    whole: { mean: number; lo: number; hi: number; color: string };
    top: { mean: number; lo: number; hi: number; color: string };
    middle: { mean: number; lo: number; hi: number; color: string };
    bottom: { mean: number; lo: number; hi: number; color: string };
    busy: number;
    colors: string[];
  };
  /** Each control's range now: its least (the readable minimum for what is set now) and its most. A light look the picture does not have: null. */
  ranges: {
    blur: [number, number];
    dark: [number, number];
    light: [number, number] | null;
    grain: [number, number];
    dither: [number, number];
    tint: [number, number];
  };
  /** What is set now. */
  now: { blur: number; dark: number; light: number | null; grain: number; dither: number; tint: { color: string; strength: number } | null; focal: Focal };
  /** The person's highlight colour (their bubbles and accents), so a tint can sit with it. */
  highlight: string;
  /** A small copy of the picture to look at (`LOOK_LONG` on its long side), as a data address. */
  picture: string;
};

const round = (v: number, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

/**
 * The brief for a picture as the editor has it now. `small`: its measured copy (./import.ts `smallOf`). `about.picture`: the small copy to look at,
 * made by the platform (a data address); without one, the measured copy itself is sent.
 */
export function briefOf(
  photo: Pick<BackdropPhoto, "width" | "height">,
  small: Pixels,
  got: Edited,
  wants: Wants,
  about: { highlight: string; shape: "phone" | "wide"; picture?: string },
): Brief {
  const stats = measure(small);
  const band = (b: { mean: number; lo: number; hi: number; color: string }) => ({ mean: round(b.mean), lo: round(b.lo), hi: round(b.hi), color: b.color });
  return {
    v: RECIPE_VERSION,
    shape: about.shape,
    size: { width: Math.round(photo.width), height: Math.round(photo.height) },
    measured: {
      whole: band(stats.whole),
      top: band(stats.top),
      middle: band(stats.middle),
      bottom: band(stats.bottom),
      busy: round(stats.busy, 4),
      colors: stats.swatches,
    },
    ranges: {
      blur: [round(got.range.blur[0], 4), round(got.range.blur[1], 4)],
      dark: [round(got.range.dark[0]), round(got.range.dark[1])],
      light: got.range.light === null ? null : [round(got.range.light[0]), round(got.range.light[1])],
      grain: [0, MAX_GRAIN],
      dither: [0, 1],
      tint: [0, MAX_TINT],
    },
    now: {
      blur: round(got.dark.blur, 4),
      dark: round(got.dark.dim),
      light: got.light === null ? null : round(got.light.dim),
      grain: round(wants.grain),
      dither: round(wants.dither),
      tint: wants.tint,
      focal: { x: round(wants.focal.x), y: round(wants.focal.y) },
    },
    highlight: about.highlight,
    picture: about.picture !== undefined && about.picture.startsWith("data:image/") ? about.picture : pngDataUri(small),
  };
}
