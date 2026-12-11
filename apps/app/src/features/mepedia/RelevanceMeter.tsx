/**
 * RelevanceMeter: a page's relevance (relevance.ts), as the founder's panel shows it: the word, the
 * figure (two places, tabular), and a bar filled that far. The fill is Sylo Light as the Sparks
 * meter draws it (it's allowed on a meter): one gradient as wide as the track, revealed up to
 * the figure, so its colour says how much is there (sky when little, through lilac, to coral when
 * full). The figure says it in numbers too, and the line under it says plainly what the figure is
 * made of, so it never reads as a measurement it isn't.
 *
 *   Relevance                                0.84
 *   ▕████████████████████████████░░░░░░░░▏
 *   Mostly current. From how new and how sure my 5 lines about Maya are.
 *
 * The fill's width is a share of the track, so a figure that changes (a correction, a forgotten
 * line) moves it on `settle`, never a jump; Reduce Motion: it changes at once.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { radius, space, spring, syloLight, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { RelevanceHelp, relevanceHint } from "./RelevanceHelp";
import { relevanceFigure, relevanceWords } from "./relevance";

export function RelevanceMeter({
  value,
  about,
  track,
}: {
  value: number;
  about: string /** The bar's groove: on a sunken card, the canvas (the default, sunken, would vanish there). */;
  track?: string;
}) {
  useLanguageUpdates();
  const words = relevanceWords(value);
  const figure = relevanceFigure(value);
  const label = t`Relevance ${figure}`;
  return (
    // one element for VoiceOver: the figure, what it's made of, and (its hint) what relevance is
    <View accessible accessibilityRole="text" accessibilityLabel={`${label}. ${words}. ${about}`} accessibilityHint={relevanceHint()}>
      <View style={styles.head}>
        <View style={styles.word}>
          <Text variant="subheadline.strong">
            <Trans>Relevance</Trans>
          </Text>
          <RelevanceHelp />
        </View>
        <Text variant="headline" style={styles.figure}>
          {relevanceFigure(value)}
        </Text>
      </View>
      <MeterBar value={value} track={track} />
      <Text variant="footnote" color="tertiary" style={styles.about}>
        {`${words}. ${about}`}
      </Text>
    </View>
  );
}

/** The bar alone, as the meter draws it: a pill groove with one gradient revealed up to `value` (0 to 1). Other meters (importance) share it. */
export function MeterBar({ value, track, style }: { value: number; track?: string; style?: StyleProp<ViewStyle> }) {
  const { colors, scheme } = useTheme();
  const reduced = useReducedMotion();
  const fill = useSharedValue(value);
  useEffect(() => {
    fill.set(reduced ? value : withSpring(value, spring("settle")));
  }, [value, reduced, fill]);
  // the fill is a share of the track; the gradient inside it is as wide as the whole track (100% ÷
  // the share), so moving the fill reveals the light instead of squeezing it
  const bar = useAnimatedStyle(() => ({ width: `${Math.max(0, Math.min(1, fill.get())) * 100}%` }));
  const light = useAnimatedStyle(() => ({ width: `${100 / Math.max(0.001, Math.min(1, fill.get()))}%` }));
  const stops = syloLight.signature[scheme];
  return (
    <View style={[styles.track, { backgroundColor: track ?? colors.bg.sunken }, style]}>
      <Animated.View style={[styles.fill, bar]}>
        <Animated.View style={[styles.light, light]}>
          <LinearGradient
            colors={stops.colors as [string, string, ...string[]]}
            locations={stops.locations as [number, number, ...number[]]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** The bar's height: a meter, not a progress bar to watch (6 pt, a pill). */
const BAR = 6;

const styles = StyleSheet.create({
  // at the largest text sizes the figure goes under the word rather than past the card's edge
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space[12], rowGap: space[2] },
  word: { flexDirection: "row", alignItems: "center", gap: space[6] },
  figure: { fontVariant: ["tabular-nums"] },
  track: { height: BAR, borderRadius: radius.full, overflow: "hidden", marginTop: space[8] },
  fill: { height: BAR, borderRadius: radius.full, overflow: "hidden" },
  light: { height: BAR },
  about: { marginTop: space[8] },
});
