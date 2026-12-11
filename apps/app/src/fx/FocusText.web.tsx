/**
 * FocusText (web twin): the same props; real text, word by word, each word focusing in with CSS
 * `filter: blur()` + rise + fade read from the caller's progress value (no CanvasKit on web).
 * Reduce Motion: a plain fade with `progress`.
 */
import { StyleSheet, View } from "react-native";
import Animated, { Easing, type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import { curves } from "../design/motion";
import { useTheme } from "../design/theme";
import { typeScale } from "../design/typography";
import { resolveTextColor } from "../ui/Text";
import type { FocusTextProps } from "./FocusText.types";

const outFn = Easing.bezierFn(...curves.out);
const BLUR = 10;
const RISE = 6;
const EACH = 0.65;
const SPREAD = 0.35;

export function FocusText({
  text,
  variant = "display",
  color = "primary",
  align = "start",
  progress,
  reduced = false,
  accessibilityLabel,
  style,
}: FocusTextProps) {
  const theme = useTheme();
  const { maxFontSizeMultiplier, ...tokenStyle } = typeScale[variant];
  const textColor = resolveTextColor(theme, color);
  const words = text.split(" ");
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={accessibilityLabel ?? text}
      style={[styles.line, align === "center" && styles.center, style]}
    >
      {words.map((w, i) => (
        <Word
          key={i}
          text={i < words.length - 1 ? `${w} ` : w}
          start={words.length > 1 ? (i / (words.length - 1)) * SPREAD : 0}
          progress={progress}
          reduced={reduced}
          style={[tokenStyle, { color: textColor }]}
          maxFontSizeMultiplier={maxFontSizeMultiplier}
        />
      ))}
    </View>
  );
}

function Word({
  text,
  start,
  progress,
  reduced,
  style,
  maxFontSizeMultiplier,
}: {
  text: string;
  start: number;
  progress: SharedValue<number>;
  reduced: boolean;
  style: object;
  maxFontSizeMultiplier?: number;
}) {
  const animated = useAnimatedStyle(() => {
    const p = progress.get();
    if (reduced) return { opacity: Math.min(1, Math.max(0, p)) };
    const q = Math.min(1, Math.max(0, (p - start) / EACH));
    const e = outFn(q);
    return {
      opacity: Math.min(1, q * 1.8),
      transform: [{ translateY: (1 - e) * RISE }],
      filter: `blur(${((1 - e) * BLUR).toFixed(2)}px)`,
    };
  });
  return (
    <Animated.Text maxFontSizeMultiplier={maxFontSizeMultiplier} aria-hidden style={[style, animated]}>
      {text}
    </Animated.Text>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", flexWrap: "wrap" },
  center: { justifyContent: "center" },
});
