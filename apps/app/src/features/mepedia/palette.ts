/**
 * Mepedia's kind colours: the product's data-viz palette, kept, one hue per kind
 * of page, a light and a dark value each. Used only as node fills, dots and 2 pt rules, and always
 * beside the kind's name (the map's chips are its legend). Every other colour on these screens is a
 * semantic role from the theme.
 *
 *   const c = kindColor('person', scheme)   // '#D84676'
 *   kindTint('person', scheme)              // the disc behind a glyph (the hue at low alpha)
 *
 * Plus the glyph each kind draws (SF Symbol ↔ Material Symbol) and the groups
 * the map's chips and the index use: ten kinds read as five, so the legend stays one row.
 */
import { mixOklab, type Scheme, withAlpha } from "@/design";
import { OPEN_BOOK_GLYPH } from "@/design/glyphs/sylo-open-book";

import type { Kind } from "./types";

/** `hsl(h s% l%)` → `#RRGGBB` (computed once, so tints can take an alpha). */
function hsl(h: number, s: number, l: number): string {
  const S = s / 100;
  const L = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`.toUpperCase();
}

/** The data-viz palette, light then dark. */
const KIND: Record<Kind, [string, string]> = {
  person: [hsl(340, 65, 56), hsl(340, 68, 70)],
  pet: [hsl(28, 70, 46), hsl(28, 75, 65)],
  org: [hsl(190, 65, 40), hsl(190, 65, 56)],
  project: [hsl(148, 52, 38), hsl(148, 55, 56)],
  place: [hsl(36, 85, 48), hsl(36, 85, 62)],
  event: [hsl(220, 62, 55), hsl(220, 65, 68)],
  decision: [hsl(8, 70, 52), hsl(8, 72, 66)],
  concept: [hsl(265, 55, 58), hsl(265, 58, 72)],
  work: [hsl(302, 45, 52), hsl(302, 50, 68)],
  interest: [hsl(80, 55, 40), hsl(80, 58, 58)],
};

/** The map's lines: at rest, and when they belong to the page you picked ("edge line / strong"). */
export const EDGE: Record<Scheme, { line: string; strong: string }> = {
  light: { line: hsl(220, 16, 38), strong: hsl(220, 18, 20) },
  dark: { line: hsl(240, 6, 72), strong: hsl(240, 4, 98) },
};

export function kindColor(kind: Kind, scheme: Scheme): string {
  return KIND[kind][scheme === "light" ? 0 : 1];
}

/** The disc behind a kind's glyph: its hue thinned, so a map of twenty reads calm, not as a rainbow. */
export function kindTint(kind: Kind, scheme: Scheme): string {
  return withAlpha(kindColor(kind, scheme), scheme === "light" ? 0.14 : 0.2);
}

/**
 * The glyph or initial on a tint. Dark uses the hue as it is (≥ 5.3:1 on its tint over the canvas).
 * Light deepens it a quarter toward ink in oklab: as they are, place (2.6:1 on white) and interest
 * (3.1) would sit under 3:1 as a mark on a pale disc; deepened, every kind holds ≥ 3.8:1 on its tint
 * (place, the lowest) and keeps its hue.
 */
/** The app's ink (text.primary, light): the dark end of a deepened mark, and the dark mark on a solid fill. */
const INK = "#111217";
const INK_LIGHT = Object.fromEntries(Object.entries(KIND).map(([k, [l]]) => [k, mixOklab(l, INK, 0.25)])) as Record<Kind, string>;
export function kindInk(kind: Kind, scheme: Scheme): string {
  return scheme === "light" ? INK_LIGHT[kind] : KIND[kind][1];
}

/**
 * The mark on a picked (solid) disc: white or ink, whichever reads better on that fill. White alone
 * fails on the light hues: 2.6:1 on light place and 1.7–2.8:1 on every dark-scheme fill; the better
 * of the two holds ≥ 4.3:1 on all twenty.
 */
export function kindMarkOnSolid(kind: Kind, scheme: Scheme): string {
  const fill = kindColor(kind, scheme);
  return contrast(fill, "#FFFFFF") >= contrast(fill, INK) ? "#FFFFFF" : INK;
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1, 7), 16);
  const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : Math.pow((c / 255 + 0.055) / 1.055, 2.4));
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Each kind's glyph (SF Symbol on iOS, Material Symbol on Android and web). `optical` sizes a glyph
 * against its neighbours on iOS (size by eye, not one box): SF's `mappin` is a needle with
 * a small head, a third of the ink of the filled glyphs beside it, so it draws larger and heavier;
 * Material's `location_on` is already a solid pin.
 */
export const KIND_GLYPH: Record<Kind, { ios: string; material: string; optical?: number; drawn?: string }> = {
  person: { ios: "person.fill", material: "person" },
  pet: { ios: "pawprint.fill", material: "pets" },
  org: { ios: "building.2.fill", material: "apartment" },
  project: { ios: "folder.fill", material: "folder" },
  place: { ios: "mappin", material: "location_on", optical: 1.3 },
  event: { ios: "calendar", material: "event" },
  decision: { ios: "arrow.triangle.branch", material: "alt_route" },
  concept: { ios: "lightbulb.fill", material: "lightbulb" },
  // a book, a film, a song: the open book, drawn from its path (./KindSymbol); the symbol names stand for lists that only name one
  work: { ios: "book.fill", material: "menu_book", drawn: OPEN_BOOK_GLYPH },
  interest: { ios: "heart.fill", material: "favorite" },
};

/** The five groups the chips and the index use (ten kinds would be a legend nobody reads): ./groups, handed on here beside the colours. */
export { GROUPS, type Group, groupOf } from "./groups";
