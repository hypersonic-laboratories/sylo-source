/**
 * AppGlyph: an app's glyph on the bar and in the sidebar's rows. The tabs draw Sylo's own (NavGlyph), and so does Code (id `remote`) on every platform: the
 * glyph its iOS bar draws as the symbol `sylo.remote.fill` (nav/NativeShell.ios.tsx), not the system's laptop, which the sidebar drew on iOS beside the
 * other apps' own glyphs. The Hub is its own colour: the accent, at rest and selected, drawn in the tabs' hand
 * (HubMark: a 24 box, a 1.75 stroke, round joins, an outline at rest and solid when selected), so it sits in the bar as one of the set and still reads as the
 * way to more apps.
 */
import { useId } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Circle, Rect, SvgXml } from "react-native-svg";

import { type PodGlyphs, podAppById, usePodApps } from "@/apps/registry";
import { cssEase, duration, nav, useReducedMotion, useTheme } from "@/design";
import { podPackGlyphs } from "@/design/glyphs/pod-glyph";
import { NAV_GLYPH_VIEWBOX, type NavGlyphId } from "@/design/glyphs/sylo-nav";
import { SELECTED_INK } from "@/nav/selectedInk";
import type { AppId } from "@/nav/tab-table";
import { isPageApp } from "@/nav/tab-table";

import { NavGlyph } from "./NavGlyph";

/**
 * The Hub's mark: four tiles in a grid, one of them round (apps to get, none yet chosen). Stroke 1.75 on the 24 box like the tab glyphs; solid when selected.
 * Never reads as a lock or a bag, which the bag it replaces did on a desktop.
 */
export function HubMark({ selected, size = nav.icon, color }: { selected: boolean; size?: number; color: string }) {
  const stroke = 1.75;
  const fill = selected ? color : "none";
  const props = { fill, stroke: color, strokeWidth: stroke, strokeLinejoin: "round" as const };
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={size} height={size} viewBox={NAV_GLYPH_VIEWBOX}>
        <Rect x={4} y={4} width={6} height={6} rx={1.75} {...props} />
        <Circle cx={17} cy={7} r={3} {...props} />
        <Rect x={4} y={14} width={6} height={6} rx={1.75} {...props} />
        <Rect x={14} y={14} width={6} height={6} rx={1.75} {...props} />
      </Svg>
    </View>
  );
}

/** `svg` (a bundle's normalized glyph) with its one ink, `currentColor`, made the colour to draw in. */
export function inked(svg: string, color: string): string {
  return svg.replaceAll("currentColor", color);
}

/**
 * `svg` with its `currentColor` ink made the tabs' selected gradient, drawn as NavGlyph draws it: over each shape's own box (objectBoundingBox), top-start to
 * bottom-end, the blue held to SELECTED_INK.hold. `id` must be unique in the document: on the web every svg shares it.
 */
export function inkedGradient(svg: string, id: string, from: string, to: string): string {
  const defs =
    `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${from}"/><stop offset="${SELECTED_INK.hold}" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>`;
  return svg.replace(/<svg\b[^>]*>/, (open) => `${open}${defs}`).replaceAll("currentColor", `url(#${id})`);
}

/**
 * A pod app's glyph: the pack glyph its manifest names (docs/specs/bundle/v1.md, rule 47), cropped so it sits on the same 24 box and optical size as the tabs. The idle outline is drawn in text.primary (the
 * `inactive` form, in the quieter ink) and the selected solid in accent.text, or with `gradient` in the tabs' selected ink; both stay mounted and cross-fade as NavGlyph's do.
 * The glyph is always the pack's (design/glyphs/pod-glyph.ts): an app whose glyph has not arrived yet, or a tool app, draws the pack's default.
 */
export function PodGlyph({
  glyphs,
  selected,
  size = nav.icon,
  instant = false,
  inactive = false,
  gradient = false,
}: {
  glyphs: PodGlyphs | undefined;
  selected: boolean;
  size?: number;
  instant?: boolean;
  inactive?: boolean;
  /** The selected solid in the tabs' gradient ink (the bar and the rail); off, the flat accent (a tile in a list). */
  gradient?: boolean;
}) {
  const { colors, scheme } = useTheme();
  // why stripped: a gradient id inside url(#…) can't carry React's punctuation
  const ink = `pink${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [from, to] = SELECTED_INK[scheme];
  const reduced = useReducedMotion() || instant;
  const fade = (visible: boolean) => ({
    transitionProperty: "opacity" as const,
    transitionDuration: reduced ? 0 : visible ? duration.quick : duration.quick * 0.6,
    transitionDelay: reduced || visible ? 0 : duration.quick * 0.4,
    transitionTimingFunction: cssEase.swap,
  });
  const drawn = glyphs ?? podPackGlyphs(undefined);
  const rest =
    inactive && drawn.inactive !== undefined
      ? inked(drawn.inactive, colors.text.tertiary)
      : inked(drawn.idle, inactive ? colors.text.tertiary : colors.text.primary);
  return (
    <View testID="pod-glyph" style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[StyleSheet.absoluteFill, fade(!selected), { opacity: selected ? 0 : 1 }]}>
        <SvgXml xml={rest} width={size} height={size} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, fade(selected), { opacity: selected ? 1 : 0 }]}>
        <SvgXml xml={gradient ? inkedGradient(drawn.selected, ink, from, to) : inked(drawn.selected, colors.accent.text)} width={size} height={size} />
      </Animated.View>
    </View>
  );
}

export function AppGlyph({ id, selected, size = nav.icon, instant = false }: { id: AppId; selected: boolean; size?: number; instant?: boolean }) {
  const { colors } = useTheme();
  // read through the hook: a pod app's glyphs arrive after the registry lists it (they are read from its files), and the bar must redraw then
  const listed = usePodApps();
  if (id === "hub") return <HubMark selected={selected} size={size} color={colors.accent.text} />;
  const pod = listed.find((app) => app.id === id) ?? podAppById(id);
  // an `a-…` id the registry does not list at this instant (it is refilled by each `bundles` frame) still draws as a pod app, with the grid symbol, and never as a tab
  if (pod !== undefined || id.startsWith("a-")) return <PodGlyph glyphs={pod?.glyphs} selected={selected} size={size} instant={instant} gradient />;
  // Music: the pack's note, drawn as a pod app's glyph is, never Code's
  if (id === "music") return <PodGlyph glyphs={podPackGlyphs("music-note")} selected={selected} size={size} instant={instant} gradient />;
  // a tab, or Code: Sylo's own glyph
  return <NavGlyph id={(isPageApp(id) ? "remote" : id) as NavGlyphId} selected={selected} size={size} instant={instant} />;
}
