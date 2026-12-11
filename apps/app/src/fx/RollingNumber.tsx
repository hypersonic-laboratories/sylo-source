/**
 * RollingNumber: a number that changes by rolling, never by blinking (per-digit
 * columns with 11 faces, changed digits only, `settle` per column, ones first then leftward,
 * tabular-nums). Sparks and counts; never money on an approval card.
 *
 *   <RollingNumber value="244.8M" variant="numeric.display" />
 *   <RollingNumber value="3%" variant="footnote" color="secondary" />
 *
 * - Each digit is a column of faces 0–9 and a second 0, so 9 → 0 rolls on forward (counting up)
 *   and 0 → 9 rolls back (counting down): the direction follows the whole number's change. A
 *   change that crosses a ten is one continuous roll (the position runs past 9 or below 0 and
 *   the strip shows it modulo 10), so no false number ever rests on screen.
 * - Only digits that changed move; each starts 40 ms after the one to its right.
 * - Anything that isn't a digit ("M", ".", "%") is plain text. A different shape (more digits, a
 *   new unit) is set without rolling: there's no column to roll in.
 * - Soft edges: while a column is between faces, a veil in the colour behind it (`surface`) fades the
 *   digits out over the line's empty top and bottom, so a rolling digit dissolves at the edge instead of
 *   being cut. At rest the veils are gone (and they cover only the room above and below the digits'
 *   ink), so a near-miss in the colour never shows on a still number.
 * - Reduce Motion: set in place. VoiceOver reads the value once, never the faces.
 * - Dynamic Type: the columns are as tall as the scaled line (the variant's cap, or the one passed),
 *   rounded to whole device pixels so eleven stacked faces never drift off the window.
 *
 * Composition: View(row, a11y label) > [Column(clip) > Animated.View(faces ×11) + veils] | Text
 */
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useRef, useState } from "react";
import { PixelRatio, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring } from "react-native-reanimated";

import { spring, type TextColorRole, type TypeToken, typeScale, useReducedMotion, useTheme, type ViewStyleProp } from "@/design";
import { withAlpha } from "../design/color";
import { Text } from "../ui/Text";
import { useFontScale } from "../ui/useFontScale";

export type RollingNumberProps = {
  /** What to show ("244.8M", "3%"). Digits roll; everything else is plain text. */
  value: string;
  variant?: TypeToken;
  color?: TextColorRole;
  /** VoiceOver's words (default: the value). */
  accessibilityLabel?: string;
  /** Dynamic Type cap (defaults to the variant's). */
  maxFontSizeMultiplier?: number;
  /** The colour behind the number, for the veils that soften a roll at the column's edges (default `bg.surface`, a card's). `null`: no veils (a see-through ground, where a veil would show as a band). */
  surface?: string | null;
  style?: ViewStyleProp;
};

const FACES = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
const STAGGER = 40;
/** Inter's digits stand 0.727 em tall, centred on the line: the room above and below them is (line − 0.727 em) / 2. A hair less, so a veil never reaches the ink. */
const DIGIT_INK = 0.74;

/**
 * How tall each edge veil is (pt): the empty room between a digit's ink and the line's edge, where a veil softens a passing digit without ever
 * touching the one at rest. 0 when there is too little room for a fade to read (a tight line).
 */
export function veilHeight(lineHeight: number, fontSize: number): number {
  const room = Math.floor((lineHeight - DIGIT_INK * fontSize) / 2);
  return room >= 2 ? room : 0;
}

/** The number in a value, for the direction of a change ("244.8M" → 244.8). */
const numeric = (v: string) => Number.parseFloat(v.replace(/[^0-9.]/g, "")) || 0;
const shape = (v: string) => v.replace(/[0-9]/g, "0");

export function RollingNumber({ value, variant = "body", color = "primary", accessibilityLabel, maxFontSizeMultiplier, surface, style }: RollingNumberProps) {
  const reduced = useReducedMotion();
  const { colors } = useTheme();
  const ground = surface === undefined ? colors.bg.surface : surface;
  // the last value and how the latest change moves (kept from the previous render, React's pattern)
  const [last, setLast] = useState(value);
  const [change, setChange] = useState<{ rolls: boolean; dir: 1 | -1 }>({ rolls: false, dir: 1 });
  if (value !== last) {
    // a new shape (more digits, a different unit) can't roll: it's set
    setChange({ rolls: !reduced && shape(last) === shape(value), dir: numeric(value) >= numeric(last) ? 1 : -1 });
    setLast(value);
  }
  const { rolls, dir } = change;

  // why scaled: a face is one line of the variant at the person's text size; a column held at the
  // token's 1× height clipped every digit at accessibility sizes (the Text inside it still grew)
  const fontScale = useFontScale();
  const token = typeScale[variant];
  const cap = maxFontSizeMultiplier ?? token.maxFontSizeMultiplier;
  const scale = cap ? Math.min(fontScale, cap) : fontScale;
  const lineHeight = PixelRatio.roundToNearestPixel(token.lineHeight * scale);
  const veil = ground === null ? 0 : veilHeight(lineHeight, token.fontSize * scale);
  const chars = value.split("");
  // ones first: the rightmost digit has stagger 0, each digit to its left 40 ms more
  let fromRight = 0;
  const delays = chars.map(() => 0);
  for (let i = chars.length - 1; i >= 0; i--) {
    if (/[0-9]/.test(chars[i])) delays[i] = STAGGER * fromRight++;
  }

  return (
    <View style={[styles.row, style]} accessible accessibilityRole="text" accessibilityLabel={accessibilityLabel ?? value}>
      {chars.map((c, i) =>
        /[0-9]/.test(c) ? (
          <Column
            key={`${chars.length}-${i}`}
            digit={Number(c)}
            roll={rolls}
            dir={dir}
            delay={delays[i]}
            lineHeight={lineHeight}
            variant={variant}
            color={color}
            cap={maxFontSizeMultiplier}
            veil={veil}
            ground={ground}
          />
        ) : (
          <Text
            key={`${chars.length}-${i}`}
            variant={variant}
            color={color}
            maxFontSizeMultiplier={maxFontSizeMultiplier}
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {c}
          </Text>
        ),
      )}
    </View>
  );
}

function Column({
  digit,
  roll,
  dir,
  delay,
  lineHeight,
  variant,
  color,
  cap,
  veil,
  ground,
}: {
  digit: number;
  roll: boolean;
  dir: 1 | -1;
  delay: number;
  lineHeight: number;
  variant: TypeToken;
  color: TextColorRole;
  cap?: number;
  /** Each edge veil's height (pt); 0 for none. */
  veil: number;
  ground: string | null;
}) {
  const face = useSharedValue(digit);
  const last = useRef(digit);

  useEffect(() => {
    const from = last.current;
    last.current = digit;
    if (from === digit) return;
    if (!roll) {
      face.set(digit);
      return;
    }
    // One continuous roll, never two legs: the position runs past 9 (or below 0) and the strip shows it
    // modulo 10, where the eleventh face (a second 0) makes the wrap seamless. Two springs in a row
    // (to the 0, a jump, on to the digit) dwelt on the 0 while the first spring settled: "244.8" →
    // "243.9" read "243.0" for 0.4 s, a number that was never true; and counting down first jumped a
    // "1" or an "8" straight to a "0".
    const at = ((face.get() % 10) + 10) % 10; // the same glyph, from wherever it was (even mid-roll)
    const to = dir > 0 && digit < at ? digit + 10 : dir < 0 && digit > at ? digit - 10 : digit;
    face.set(at);
    face.set(withDelay(delay, withSpring(to, spring("settle"))));
  }, [digit, roll, dir, delay, face]);

  // the shown face: the position modulo 10 (9 → 10 is the second 0; past it, the first 0 again)
  const strip = useAnimatedStyle(() => ({ transform: [{ translateY: -(((face.get() % 10) + 10) % 10) * lineHeight }] }));
  // the veils show only between faces: none on a number at rest, full once the strip is a twentieth of a face off (by then a digit's ink is
  // in the room the veil covers); a face passing square through the window mid-roll needs none, and it dips for that frame
  const veils = useAnimatedStyle(() => {
    const v = face.get();
    return { opacity: Math.min(1, Math.abs(v - Math.round(v)) * 20) };
  });

  return (
    <View style={[styles.column, { height: lineHeight }]} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={strip}>
        {FACES.map((f, i) => (
          <Text key={i} variant={variant} color={color} maxFontSizeMultiplier={cap} style={[styles.face, { height: lineHeight }]}>
            {f}
          </Text>
        ))}
      </Animated.View>
      {veil > 0 && ground !== null ? (
        <Animated.View style={[StyleSheet.absoluteFill, veils]} pointerEvents="none">
          <LinearGradient colors={[ground, withAlpha(ground, 0)]} style={[styles.veil, styles.top, { height: veil }]} />
          <LinearGradient colors={[withAlpha(ground, 0), ground]} style={[styles.veil, styles.bottom, { height: veil }]} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start" },
  column: { overflow: "hidden" },
  face: { fontVariant: ["tabular-nums"], textAlign: "center" },
  veil: { position: "absolute", left: 0, right: 0 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
