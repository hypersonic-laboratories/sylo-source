/**
 * The egg's colours, from the creature inside it: a warm shell in its colour family (the creature's light fur
 * warmed toward cream, shading to a deeper rim of its body colour), speckles in its body colour, cracks that glow
 * with its colour from inside, and a bloom of its own colour when it hatches. The ring is Sylo Light.
 *
 * Plain hex strings (both renderers take them); made once per creature and scheme, never per frame.
 */
import { SHAPES, type ShapeId } from "../../../presence/plush/shapes";
import type { SpeciesArt } from "../../../presence/rig/species";

export type EggLook = {
  shellHi: string;
  shellMid: string;
  shellRim: string;
  /** The inside of the shell, seen on the broken pieces' edges: paler and matte. */
  inner: string;
  /** The warm light thrown up from the ground onto the egg's underside. */
  bounce: string;
  speck: [string, string];
  crack: string;
  /** The creature's light, seen through the cracks. */
  glow: string;
  bloom: string;
  ring: string;
  shadow: string;
  shadowAlpha: number;
  edge: string;
  edgeAlpha: number;
  /** The outline's width (pt). */
  edgeWidth: number;
  /** The shell turning away from the light all round its rim (light mode: so a pale egg's lit side still has an edge on a white canvas). */
  rimShade: string;
  rimShadeAlpha: number;
};

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** a → b by k (0..1), in sRGB (these are near neighbours: no need for a perceptual mix). */
export function mixHex(a: string, b: string, k: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x
    .map((v, i) => Math.round(v + (y[i] - v) * k))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
}

const CREAM = "#F6E7D2";
const WHITE = "#FFFFFF";
const BLACK = "#000000";
// Sylo Light's lilac: the deeper beam lilac on light (pale lilac vanishes on white as a stroke), the ring's own on dark
const RING = { light: "#C58FD6", dark: "#E8B7E2" };

/** A colour's relative luminance (WCAG). */
export function luminance(hex: string): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The contrast ratio of two colours (WCAG, 1..21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The outline holds this much contrast against the canvas: the egg is the control, and its edge is what shows where it is (WCAG 1.4.11). */
export const EDGE_CONTRAST = 3;

/** The least opacity at which `color` laid over `canvas` reaches `ratio` against the canvas (1 if it never does). */
export function alphaFor(color: string, canvas: string, ratio: number): number {
  for (let a = 0; a <= 1.0001; a += 0.01) if (contrast(mixHex(canvas, color, a), canvas) >= ratio) return Math.min(1, a);
  return 1;
}

/** `canvas`: the screen's background (the theme's bg.canvas), which the egg's edge is measured against. */
export function eggLook(art: Pick<SpeciesArt, "body" | "light">, dark: boolean, canvas: string = dark ? "#0B0B0C" : "#FFFFFF"): EggLook {
  const warm = mixHex(art.light, CREAM, 0.35);
  const edge = mixHex(art.body, BLACK, 0.4);
  return {
    shellHi: mixHex(warm, WHITE, 0.55),
    shellMid: mixHex(warm, art.body, 0.1),
    shellRim: mixHex(warm, art.body, 0.4),
    inner: mixHex(warm, WHITE, 0.7),
    bounce: mixHex(warm, art.body, 0.25),
    speck: [mixHex(art.body, BLACK, 0.18), mixHex(art.body, warm, 0.35)],
    crack: mixHex(art.body, BLACK, 0.55),
    glow: mixHex(art.body, "#FFF1D0", 0.55),
    bloom: mixHex(art.body, WHITE, 0.35),
    ring: dark ? RING.dark : RING.light,
    shadow: BLACK,
    shadowAlpha: dark ? 0.55 : 0.34,
    edge,
    // dark: the cream shell is its own edge on a near-black canvas; light: a warm outline dark enough to hold 3:1
    edgeAlpha: dark ? 0.1 : alphaFor(edge, canvas, EDGE_CONTRAST),
    edgeWidth: dark ? 1 : 1.25,
    rimShade: mixHex(warm, art.body, 0.55),
    rimShadeAlpha: dark ? 0 : 0.55,
  };
}

/** The colours an egg is made from: a bot's own (its body, and a light of it for the shell's warmth), otherwise the creature's art. */
export function eggColors(bot: ShapeId | null, art: Pick<SpeciesArt, "body" | "light">): Pick<SpeciesArt, "body" | "light"> {
  if (!bot) return { body: art.body, light: art.light };
  const body = SHAPES[bot].color;
  return { body, light: mixHex(body, WHITE, 0.6) };
}
