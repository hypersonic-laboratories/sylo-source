/**
 * The selected tab glyph's ink (the founder: "keep it mostly the blue accent but a hint of gradient
 * pink like our shield"): the accent blue across most of the glyph, turning toward the brand's
 * lilac-pink only at its far corner (top-start → bottom-end), never a rainbow. ONE source for every
 * bar: Android's SyloNav (NavGlyph), the web's sidebar and capsule (SyloNav.web), and iOS's selected
 * images, which scripts/brand/make-nav-symbols.mjs reads from this file (keep the four pairs as
 * plain hex literals, one line each: the generator parses them).
 *
 *   const [from, to] = SELECTED_INK[scheme];    // the blue, the pink
 *   SELECTED_INK.hold                           // how far the blue holds before it turns (0–1)
 *
 * - light: accent.text (light), then a deep orchid; dark: accent.text (dark), then Sylo Light's lilac.
 *   The light pink is deeper than the brand lilac because the pale lilac vanishes as ink on white
 *   (why the beam swaps it).
 * - Contrast: each pink sits at (light) or above (dark) its blue's luminance, so wherever the blue
 *   holds 3:1 for a glyph the pink does too: light #9E3C8C 6.0:1 on white (the blue 6.2:1), dark
 *   #E8B7E2 11.5:1 on the canvas (the blue 9.7:1). The high-contrast pairs (iOS Increase Contrast)
 *   are a step further each way.
 * - iOS: the system bar shows these only once the binary carries the selected image sets
 *   (assets/ios-symbols/sylo.<tab>.selected.imageset, copied by plugins/withSyloSymbols.js). Until
 *   then SELECTED_GRADIENT_IN_BINARY stays false and the bar is exactly as before.
 */
import type { Scheme } from "@/design";

export const SELECTED_INK = {
  light: ["#1F64A3", "#9E3C8C"],
  dark: ["#7CBCF0", "#E8B7E2"],
  lightHighContrast: ["#154C7E", "#7A2468"],
  darkHighContrast: ["#A9D3F5", "#F3D3EE"],
  hold: 0.5,
} as const satisfies Record<Scheme | "lightHighContrast" | "darkHighContrast", readonly [string, string]> & { hold: number };

/**
 * iOS: the installed binary has the selected image sets in its asset catalog. Flip to true only in
 * the commit that ships with the rebuild that copied them (a name the catalog lacks is an empty tab).
 */
export const SELECTED_GRADIENT_IN_BINARY = true;
