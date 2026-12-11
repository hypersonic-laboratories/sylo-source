/**
 * The picture behind the app, when the background is one (./appearance.ts `background: "photo"`): where it is, how it is treated for each look, and
 * the colours the fades and the bars take from it. Kept apart from the theme, as the sky's colours are (./sky-store.ts), so that choosing or changing
 * a picture redraws what draws it and nothing else.
 *
 *   useBackdrop.getState().set(photo);          // a picture, planned (./backdrop/plan.ts)
 *   const photo = useBackdrop((s) => s.photo);  // null: none chosen, or it could not be read; the app then has no background
 *
 * This is the picture as it is drawn now. What a device keeps between launches (the last four, sealed) is ./backdrop/keeper.ts, which fills this
 * when the app opens (features/settings/background/keep.ts); a developer's switch can fill it too (dev/backdrop-fixture.ts).
 */
import { create } from "zustand";

import { type Look, type Tint, type Treatment, type Veil, veilOf } from "./backdrop/derive";
import type { Focal } from "./backdrop/fit";

/** A picture's colour in the three bands words sit in, after its treatment: what a fade at the header or the bar dissolves into before it is drawn as the picture itself. */
export type BandColors = { top: string; middle: string; bottom: string };

export type BackdropPhoto = {
  /** The record it is kept under on this device (./backdrop/kept.ts); none for a picture that is not kept (a developer's, or one no keys could seal). */
  id?: string;
  /** Where the picture is (a file, or a data URI). */
  uri: string;
  /** The tidy picture before any softening: what an editor opens again. The same file as `uri` for a picture that needed none. */
  original: string;
  /** A small, heavily blurred copy of it: what fills a window around the picture where the picture does not cover it (ui/PhotoScene.tsx). */
  surround: string;
  /** A small copy of it, as it was chosen: what a page that lists backgrounds shows for it, with no file opened. */
  thumb?: string;
  /** Its size as it is stored, in its own pixels (what `fit` holds its enlargement to). */
  width: number;
  height: number;
  /** The point the person cares about, kept in view as a window changes shape. */
  focal: Focal;
  /** The picture's own colour, before any veil: what stands in for it for the moment before its file can be read. */
  ground: string;
  /** Its treatment for each look; no light one for a picture too dark to lighten. */
  dark: Treatment;
  light: Treatment | null;
  /** Its colours by band for each look it has (the light look's are the dark look's where it has none). */
  colors: Record<Look, BandColors>;
  /** A person's own wash of colour over it (the editor's), or none. Drawn as part of the veil (`veilFor`), never baked into the picture. */
  tint?: Tint | null;
  /** Grain over it, 0 to `MAX_GRAIN` (./backdrop/grain.ts): drawn, not baked. */
  grain?: number;
  /** How far it is dithered, 0 to 1 (./backdrop/dither.ts): baked into the file that is shown. */
  dither?: number;
  /** One flat colour standing in for a kept picture until the keys come and it is read (features/settings/background/keep.ts): no picture to list, edit or remove yet. */
  standIn?: boolean;
  /** The floors its treatment was planned to, for the tint, softening, grain and dithering it has: what the editor's sliders cannot go under. */
  floor?: Floors;
};

/** A picture's floors: the least softening, and the least veil for each look (no light look: null). */
export type Floors = {
  blur: number;
  dark: number;
  light: number | null;
  /** The least veil for each look when the device asks for more contrast (Android's high-contrast text). Absent in a record from before these were kept. */
  darkMore?: number;
  lightMore?: number | null;
};

type BackdropState = {
  photo: BackdropPhoto | null;
  /** A developer's switch put the picture here: the background is a picture whatever is chosen, and nothing is kept (dev/backdrop-fixture.ts). */
  dev: boolean;
  set: (photo: BackdropPhoto | null, dev?: boolean) => void;
};

export const useBackdrop = create<BackdropState>()((set) => ({ photo: null, dev: false, set: (photo, dev = false) => set({ photo, dev }) }));

/** The treatment a picture is drawn with for `look`: its own for that look, its dark one where it has no light one. */
export function treatmentFor(photo: BackdropPhoto, look: Look): Treatment {
  return look === "light" && photo.light !== null ? photo.light : photo.dark;
}

/** What of a picture its veil is worked out from (its floors named by the type, not by a word in quotes: the web's icon font check reads those). */
type Veiled = { dark: Treatment; light: Treatment | null; tint?: Tint | null; floor?: Floors };

/**
 * The one veil a picture is drawn under for `look`: its dim and its tint together (./backdrop/derive.ts `veilOf`). `strict`: the device asks for more
 * contrast, and the veil is then at least what that takes, whatever the person chose.
 */
export function veilFor(photo: Veiled, look: Look, strict = false): Veil {
  const light = look === "light" && hasLight(photo, strict);
  const t = light && photo.light !== null ? photo.light : photo.dark;
  const more = strict ? (light ? (photo.floor?.lightMore ?? 0) : (photo.floor?.darkMore ?? 0)) : 0;
  return veilOf(Math.max(t.dim, more), t.look, photo.tint ?? null);
}

/** Whether the picture has a light look to draw: it has one, and where the device asks for more contrast, one that still reads at that strength. */
export function hasLight(photo: Omit<Veiled, "dark" | "tint">, strict = false): boolean {
  if (photo.light === null) return false;
  return !strict || photo.floor === undefined || photo.floor.lightMore === undefined || photo.floor.lightMore !== null;
}
