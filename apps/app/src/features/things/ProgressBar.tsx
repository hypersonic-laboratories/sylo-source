/**
 * ProgressBar: how a task is getting on, a thin line under its words. With a percentage it shows that and moves when the number does; a task that
 * is running and says no number shows the same line with a soft band sliding along it (`percent` left out), never an invented number. Under
 * Reduce Motion, and while the app or the screen is out of sight, nothing slides: the line holds a still, half-strength fill.
 * `barOf` (./bar.ts) decides which tasks get one; every list and the detail ask it, so a running task has a bar everywhere.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { useLivingMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";

const HEIGHT = 3;
/** The sliding band's share of the line, and how long one pass takes. */
const BAND = 0.4;
const PASS_MS = 1500;

export function ProgressBar({ percent }: { percent?: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  if (percent === undefined) return <WorkingBar />;
  const shown = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t`Progress`}
      accessibilityValue={{ min: 0, max: 100, now: shown, text: t`${shown} percent` }}
      style={[styles.track, { backgroundColor: colors.border.subtle }]}
    >
      <View style={[styles.fill, { width: `${shown}%`, backgroundColor: colors.accent.solid }]} />
    </View>
  );
}

/** A band that slides along the line; no number is read out, only that it is going. */
function WorkingBar() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const moving = useLivingMotion();
  const [width, setWidth] = useState(0);
  const slide = useSharedValue(0);
  useEffect(() => {
    if (!moving || width === 0) {
      cancelAnimation(slide);
      slide.set(0);
      return;
    }
    slide.set(0);
    slide.set(withRepeat(withTiming(1, { duration: PASS_MS, easing: Easing.inOut(Easing.quad) }), -1, false));
    return () => cancelAnimation(slide);
  }, [moving, width, slide]);
  const band = width * BAND;
  const bandStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -band + slide.get() * (width + band) }] }));
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t`Progress`}
      accessibilityValue={{ text: t`Working` }}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      style={[styles.track, { backgroundColor: colors.border.subtle }]}
    >
      {moving ? (
        <Animated.View style={[styles.fill, { width: band, backgroundColor: colors.accent.solid }, bandStyle]} />
      ) : (
        <View style={[styles.fill, styles.still, { backgroundColor: colors.accent.solid }]} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: HEIGHT, borderRadius: HEIGHT / 2, overflow: "hidden" },
  fill: { height: HEIGHT, borderRadius: HEIGHT / 2 },
  still: { width: "100%", opacity: 0.45 },
});
