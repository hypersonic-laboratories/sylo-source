/**
 * NavGlyph: a tab's Sylo glyph (src/design/glyphs/sylo-nav.ts, the same geometry iOS draws as custom
 * SF Symbols), outlined in text.primary when idle and solid when selected,
 * in the selected ink: the accent blue with a hint of the brand's pink at its far corner
 * (nav/selectedInk.ts, shared with the web; the founder's call). Both states share one silhouette, so the swap never changes size. Idle
 * is primary, not secondary, on glass: like the iOS bar's monochrome items, and the only ink that
 * holds 4.5:1 over the worst backdrop a translucent capsule can sit on (contrast gate). Both states stay mounted and
 * cross-fade in `quick` 150 on `swap` (an in-place swap; the outgoing layer waits
 * 60 ms so the shared ink never dims; instant under Reduce Motion), so the fill never pops and the
 * glyph never changes size.
 *
 *   <NavGlyph id="chat" selected={focused} />
 */
import { useId } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { cssEase, duration, nav, navMaterial, useReducedMotion, useTheme } from "@/design";
import { NAV_GLYPH_VIEWBOX, type NavGlyphId } from "@/design/glyphs/sylo-nav";
import { useNavGlyphs } from "@/nav/glyphSet";
import { SELECTED_INK } from "@/nav/selectedInk";
import { Text } from "@/ui";

export function NavGlyph({
  id,
  selected,
  size = nav.icon,
  instant = false,
  tint,
}: {
  id: NavGlyphId;
  selected: boolean;
  size?: number;
  instant?: boolean;
  /** One ink, the solid shape: a glyph on a plate of its own colour (the Journal's group marks), where the bar's two inks would not read. */
  tint?: string;
}) {
  const { colors, scheme } = useTheme();
  const reduced = useReducedMotion() || instant;
  const g = useNavGlyphs()[id];
  const [from, to] = SELECTED_INK[scheme];
  // why stripped: a gradient id inside url(#…) can't carry React's punctuation (and on the web every
  // <svg> shares one document, so each glyph needs its own)
  const ink = `ink${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  // the incoming layer fades in over `quick`; the outgoing one holds for 40 % of it, then fades out over
  // the rest, so the ink both layers share never dips below ~0.9 alpha mid-swap (two opposite fades
  // running together dim it to 0.75 in a muddy mix of the two colours). Instant under Reduce Motion.
  if (tint !== undefined) {
    return (
      <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Svg width={size} height={size} viewBox={NAV_GLYPH_VIEWBOX}>
          <Path d={g.selected} fill={tint} />
        </Svg>
      </View>
    );
  }
  const fade = (visible: boolean) => ({
    transitionProperty: "opacity" as const,
    transitionDuration: reduced ? 0 : visible ? duration.quick : duration.quick * 0.6,
    transitionDelay: reduced || visible ? 0 : duration.quick * 0.4,
    transitionTimingFunction: cssEase.swap,
  });
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[StyleSheet.absoluteFill, fade(!selected), { opacity: selected ? 0 : 1 }]}>
        <Svg width={size} height={size} viewBox={NAV_GLYPH_VIEWBOX}>
          <Path d={g.idle} fill={colors.text.primary} />
        </Svg>
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, fade(selected), { opacity: selected ? 1 : 0 }]}>
        <Svg width={size} height={size} viewBox={NAV_GLYPH_VIEWBOX}>
          <Defs>
            {/* over the glyph's own box, top-start to bottom-end: the blue holds, then turns */}
            <LinearGradient id={ink} x1="0" y1="0" x2="1" y2="1">
              <Stop offset={0} stopColor={from} />
              <Stop offset={SELECTED_INK.hold} stopColor={from} />
              <Stop offset={1} stopColor={to} />
            </LinearGradient>
          </Defs>
          <Path d={g.selected} fill={`url(#${ink})`} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** The Chat badge: "" = a 6 dp dot, "1"…"9+" = a 16 dp count, in navMaterial.badge. */
export function NavBadge({ value }: { value: string }) {
  const { isDark } = useTheme();
  const dot = value === "";
  return (
    <View pointerEvents="none" style={[dot ? styles.dot : styles.count, { backgroundColor: navMaterial.badge[isDark ? 1 : 0] }]}>
      {dot ? null : (
        <Text variant="caption2" allowFontScaling={false} style={[styles.countText, { color: navMaterial.badgeText }]}>
          {value}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // why these offsets: M3 anchors the dot on the icon's top-end corner and the count 12 dp in from its start
  dot: { position: "absolute", top: -1, end: -3, width: nav.badgeDot, height: nav.badgeDot, borderRadius: nav.badgeDot / 2 },
  count: {
    position: "absolute",
    top: -5,
    start: 12,
    minWidth: nav.badge,
    height: nav.badge,
    borderRadius: nav.badge / 2,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  countText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
});
