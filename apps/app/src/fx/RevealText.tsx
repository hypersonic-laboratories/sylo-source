/**
 * RevealText: one display line that focuses in (rare tier only; Arrival's "Hi, I'm your Sylo.").
 *
 *   <RevealText text="Hi, I'm your Sylo." variant="display.xl" align="center" delay={2000} />
 *   <RevealText text="Sylo" by="glyph" />
 *
 * Each word (or glyph) rises 7 pt, scales .97 -> 1 and fades in, staggered so the whole line lands
 * within 400 ms. Mounting plays it once (nothing else animates on mount). Runs as Reanimated CSS
 * animations on the UI thread. Reduce Motion: one 200 ms fade, no rise, no stagger.
 *
 * The container carries the accessible label and Dynamic Type size; the pieces are hidden from
 * VoiceOver. iOS has no view blur, so the "focus" is opacity + rise + scale.
 * The designed Skia-paragraph version (per-glyph blur) is a later upgrade behind the same props.
 *
 * Composition: View(a11y label) > word Views (wrap) > Animated.Text pieces
 */
import { Fragment } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, ms } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import type { TextColorRole } from "../design/tokens";
import { type TypeToken, typeScale } from "../design/typography";
import { useReducedMotion } from "../design/useReducedMotion";
import { resolveTextColor } from "../ui/Text";

export type RevealTextProps = {
  text: string;
  variant?: TypeToken;
  color?: TextColorRole;
  by?: "word" | "glyph";
  /** ms before the first piece starts. */
  delay?: number;
  align?: "start" | "center";
  style?: ViewStyleProp;
};

const RISE = {
  from: { opacity: 0, transform: [{ translateY: 7 }, { scale: 0.97 }] },
  to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
};
const FADE = { from: { opacity: 0 }, to: { opacity: 1 } };
const TOTAL = 400; // the whole line lands within 400 ms

export function RevealText({ text, variant = "display", color = "primary", by = "word", delay = 0, align = "start", style }: RevealTextProps) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { maxFontSizeMultiplier, ...tokenStyle } = typeScale[variant];
  const textColor = resolveTextColor(theme, color);

  const words = text.split(" ");
  const pieces = by === "glyph" ? words.map((w) => Array.from(w)) : words.map((w) => [w]);
  const count = pieces.reduce((n, w) => n + w.length, 0);
  const each = by === "glyph" ? 260 : 300;
  const stagger = count > 1 ? Math.min(40, (TOTAL - each) / (count - 1)) : 0;

  let index = 0;
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={text} style={[styles.line, align === "center" && styles.center, style]}>
      {pieces.map((word, wi) => (
        <View key={wi} style={styles.word} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {word.map((piece, pi) => {
            const i = index++;
            return (
              <Fragment key={pi}>
                <Animated.Text
                  maxFontSizeMultiplier={maxFontSizeMultiplier}
                  style={[
                    tokenStyle,
                    { color: textColor },
                    {
                      animationName: reduced ? FADE : RISE,
                      animationDuration: ms(reduced ? 200 : each),
                      animationDelay: ms(delay + (reduced ? 0 : i * stagger)),
                      animationFillMode: "both",
                      animationTimingFunction: cssEase.out,
                    },
                  ]}
                >
                  {piece}
                </Animated.Text>
              </Fragment>
            );
          })}
          {wi < pieces.length - 1 ? (
            <Animated.Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={[tokenStyle, { color: textColor }]}>
              {" "}
            </Animated.Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", flexWrap: "wrap" },
  center: { justifyContent: "center" },
  word: { flexDirection: "row" },
});
