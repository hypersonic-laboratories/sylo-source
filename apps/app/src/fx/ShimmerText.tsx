/**
 * ShimmerText: the status line ("Reading opentable.com…"), after KyKu InkBand.
 *
 *   <ShimmerText text="Reading opentable.com…" />
 *   <ShimmerText text="Working on it…" active={isLoopOwner} />
 *
 * Base words in a muted role; a band DARKER than the words (ink mixed 20% toward violet — never a
 * lighter band, which lit pale letters at 2:1) sweeps across at 140 pt/s. Per-glyph strength
 * follows exp(−3d²) over ±26 pt. Passes go forth and back with strengths 1 → 0.6 → 0.35; after those three, each
 * pass at the last strength is followed by a rest (REST, about as long as a pass), the band parked off the words and the frame
 * clock stopped, until the text changes (which restarts the sequence).
 *
 * No MaskedView in this binary, so the band is built from N narrow clip slices, each showing the ink
 * copy of the text at its slice's exp(−3d²) opacity, all riding one UI-thread clock. Single line.
 * Under Reduce Motion the overlay is removed and the words are simply muted. The a11y label is the
 * plain text. (The design wants this loop in `sylo-loops` / Core Animation; not in this binary — noted.)
 *
 * Composition: View > Text(base, measured) · Animated window(+head) > slices > Animated(−head) > Text(ink)
 */
import { useEffect, useState } from "react";
import { type ColorValue, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { mixOklab } from "../design/color";
import { ms } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import type { TextColorRole } from "../design/tokens";
import { p } from "../design/tokens";
import type { TypeToken } from "../design/typography";
import { useLivingMotion } from "../design/useReducedMotion";
import { Text } from "../ui/Text";

export type ShimmerTextProps = {
  text: string;
  variant?: TypeToken;
  /** Base (muted) colour role. */
  color?: TextColorRole;
  /** A raw base colour over the role (iOS PlatformColor inside system glass). */
  ink?: ColorValue;
  /** Run the sweep (the ambient priority decides who owns the loop). Default true. */
  active?: boolean;
  /** Dynamic Type cap (defaults to the variant's). */
  maxFontSizeMultiplier?: number;
  style?: ViewStyleProp;
};

const HALF = 26; // band reaches 26 pt either side of its centre (KyKu)
const SPEED = 140; // pt/s on every line
const SLICES = 13; // why: 4 pt slices make the stepped exp(−3d²) profile read as smooth at text sizes
const SLICE_W = (HALF * 2) / SLICES;
const PROFILE = Array.from({ length: SLICES }, (_, i) => {
  const d = (i + 0.5 - SLICES / 2) / (SLICES / 2); // -1..1
  return Math.exp(-3 * d * d);
});
const STRENGTHS = [1, 0.6, 0.35];
/**
 * The rest between passes once the opening three have run (ms): about as long as a pass over a status line (one of 100 pt sweeps in ~1.5 s), so
 * the line breathes rather than sweeping every frame for as long as the work runs. The frame clock is stopped while it rests.
 */
const REST = 1500;

export function ShimmerText({ text, variant = "subheadline.strong", color = "tertiary", ink, active = true, maxFontSizeMultiplier, style }: ShimmerTextProps) {
  const theme = useTheme();
  const run = useLivingMotion(active);
  const [w, setW] = useState(0);
  const band = mixOklab(theme.colors.text.primary, theme.isDark ? p.lilac : p.violet, 0.2);

  const head = useSharedValue(-HALF * 2);
  const strength = useSharedValue(0);
  const elapsed = useSharedValue(0);
  const last = useSharedValue(-1);
  // the pass the band is on, and 1 while it rests between two (the clock does nothing until the rest is over)
  const pass = useSharedValue(0);
  const parked = useSharedValue(0);
  // the line resting now, by its words: a new line is never resting (a rest asked for by the line before it lands on nothing)
  const [restingFor, setRestingFor] = useState<string | null>(null);
  const [lineSeen, setLineSeen] = useState(text);
  if (lineSeen !== text) {
    setLineSeen(text);
    setRestingFor(null);
  }
  const resting = restingFor === text;
  const travel = w + HALF * 4;
  const passMs = (travel / SPEED) * 1000;

  const frame = useFrameCallback((info) => {
    "worklet";
    if (passMs <= 0 || parked.get() === 1) return;
    const now = info.timestamp;
    const prev = last.get();
    last.set(now);
    if (prev < 0) return;
    const e = elapsed.get() + Math.min(now - prev, 64);
    const k = Math.floor(e / passMs);
    if (k >= STRENGTHS.length && k > pass.get()) {
      // a pass after the opening three has ended: rest before the next, the band parked off the words where that pass begins
      pass.set(k);
      elapsed.set(k * passMs);
      head.set(-HALF * 2 + (k % 2 === 0 ? 0 : travel));
      parked.set(1);
      scheduleOnRN(setRestingFor, text);
      return;
    }
    pass.set(k);
    elapsed.set(e);
    const local = (e - k * passMs) / passMs;
    const forward = k % 2 === 0;
    head.set(-HALF * 2 + (forward ? local : 1 - local) * travel);
    strength.set(STRENGTHS[Math.min(k, STRENGTHS.length - 1)]);
  }, false);
  // why: useFrameCallback's autostart flag is read once at mount; the gate must toggle it live
  const live = run && w > 0 && !resting;
  useEffect(() => {
    frame.setActive(live);
  }, [frame, live]);

  // the rest over, the next pass runs from where the band was parked
  useEffect(() => {
    if (!resting) return;
    const timer = setTimeout(() => {
      last.set(-1);
      parked.set(0);
      setRestingFor(null);
    }, ms(REST));
    return () => clearTimeout(timer);
  }, [resting, last, parked]);

  // a new line restarts the pass sequence at full strength
  useEffect(() => {
    elapsed.set(0);
    last.set(-1);
    pass.set(0);
    parked.set(0);
  }, [text, elapsed, last, pass, parked]);

  const windowStyle = useAnimatedStyle(() => ({
    opacity: strength.get(),
    transform: [{ translateX: head.get() - HALF }],
  }));
  const counterStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -(head.get() - HALF) }] }));

  return (
    <View style={[styles.row, style]} accessible accessibilityLabel={text}>
      <Text
        variant={variant}
        color={color}
        numberOfLines={1}
        ellipsizeMode="tail"
        fillLine
        maxFontSizeMultiplier={maxFontSizeMultiplier}
        style={ink ? { color: ink } : undefined}
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
      >
        {text}
      </Text>
      {run && w > 0 ? (
        <Animated.View pointerEvents="none" style={[styles.window, windowStyle]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {PROFILE.map((alpha, i) => (
            <View key={i} style={[styles.slice, { left: i * SLICE_W, opacity: alpha }]}>
              <Animated.View style={[styles.counter, { width: w, marginLeft: -i * SLICE_W }, counterStyle]}>
                <Text variant={variant} numberOfLines={1} fillLine maxFontSizeMultiplier={maxFontSizeMultiplier} style={{ color: band, width: w }}>
                  {text}
                </Text>
              </Animated.View>
            </View>
          ))}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // never wider than the line it sits in: a long status (a search query) ends in an ellipsis, not off both edges
  row: { alignSelf: "flex-start", maxWidth: "100%", flexShrink: 1 },
  window: { position: "absolute", top: 0, bottom: 0, left: 0, width: HALF * 2 },
  slice: { position: "absolute", top: 0, bottom: 0, width: SLICE_W + 0.5, overflow: "hidden" },
  counter: { position: "absolute", top: 0, left: 0 },
});
