/**
 * KindDisc: what a row is about, as one of Sylo's own kind glyphs on a clay-pastel disc (a flight,
 * a passport, a tooth…), for the Journal, Approvals and Routines. Anything without a kind keeps
 * its letter disc (LetterDisc) or its plain glyph: the founder's fallback.
 *
 *   <KindDisc kind="passport" />            // 40 pt, the glyph at 22
 *
 * - The glyphs are drawn in code like the tab glyphs (scripts/brand/kind-glyphs; GENERATED into
 *   src/design/glyphs/sylo-kinds.ts) and rendered with react-native-svg on every platform, so they
 *   look the same on iOS, Android and the web.
 * - The fill says the family, from the clay palette the letter discs use: travel powder
 *   blue, food peach, money cream, health blush, home slate, people and pets mauve, plans lilac,
 *   messages coral. Ink glyph on pastel, the same >= 7:1 the letters hold, in both themes.
 * - Decorative to assistive tech: the row says what it is in words.
 */
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { KIND_GLYPH_VIEWBOX, KIND_GLYPHS, type KindGlyphId } from "../design/glyphs/sylo-kinds";
import type { ViewStyleProp } from "../design/styles";

const INK = "#111217";

// the clay palette's families (LetterDisc draws its letters on the same eight)
const TRAVEL = "#B3CEE3";
const FOOD = "#EBAF9B";
const MONEY = "#F3E4D5";
const HEALTH = "#EDC8BD";
const HOME = "#93ADC8";
const LIFE = "#BB94A6";
const PLANS = "#CDB2D0";
const MESSAGES = "#EC997F";

export const KIND_FILL: Record<KindGlyphId, string> = {
  flight: TRAVEL,
  hotel: TRAVEL,
  passport: TRAVEL,
  car: TRAVEL,
  dining: FOOD,
  receipt: MONEY,
  tag: MONEY,
  tooth: HEALTH,
  pill: HEALTH,
  health: HEALTH,
  eye: HEALTH,
  home: HOME,
  wrench: HOME,
  package: HOME,
  paw: LIFE,
  gift: LIFE,
  ticket: PLANS,
  calendar: PLANS,
  run: PLANS,
  envelope: MESSAGES,
};

export function KindDisc({ kind, size = 40, style }: { kind: KindGlyphId; size?: number; style?: ViewStyleProp }) {
  const glyph = Math.round(size * 0.55);
  return (
    <View
      style={[styles.disc, { width: size, height: size, borderRadius: size / 2, backgroundColor: KIND_FILL[kind] }, style]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Svg width={glyph} height={glyph} viewBox={KIND_GLYPH_VIEWBOX}>
        <Path d={KIND_GLYPHS[kind]} fill={INK} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  disc: { alignItems: "center", justifyContent: "center" },
});
