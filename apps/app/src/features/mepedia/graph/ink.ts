/**
 * The graph's colours in this theme, as strings both renderers paint with: a hue per kind (the map's own, ../palette), the edge ink the map
 * uses, the names' ink and the halo that keeps them clear of lines, you in your blue, and the ring on the picked page.
 */
import { useMemo } from "react";

import { type Scheme, useTheme } from "@/design";

import { EDGE, kindColor } from "../palette";

import { KIND_ORDER } from "./feed";

export type GrowInk = {
  scheme: Scheme;
  /** A hue per kind, in `KIND_ORDER`. */
  kinds: string[];
  edge: string;
  edgeStrong: string;
  name: string;
  halo: string;
  /** You (or the page a scope is round), and the glow behind it. */
  centre: string;
  glow: string;
  /** The ring on the picked page. */
  ring: string;
};

export function useGrowInk(): GrowInk {
  const { colors, scheme, background } = useTheme();
  return useMemo<GrowInk>(
    () => ({
      scheme,
      kinds: KIND_ORDER.map((k) => kindColor(k, scheme)),
      edge: EDGE[scheme].line,
      edgeStrong: EDGE[scheme].strong,
      name: colors.text.primary,
      // the stage's own colour; over a person's picture the page is clear (no colour at all), so a name takes a halo of the far end from its ink,
      // or a line would run through its letters (the sky keeps its own: its card is glass)
      halo: background === "photo" ? (scheme === "dark" ? "rgba(0,0,0,0.7)" : "rgba(255,255,255,0.8)") : colors.bg.canvas,
      centre: colors.bubble.meBg,
      glow: colors.accent.solid,
      ring: colors.text.primary,
    }),
    [colors, scheme, background],
  );
}
