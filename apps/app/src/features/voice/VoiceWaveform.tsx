/**
 * The level strip: one bar per fixed slice of the take (`BAR_MS`), the newest at the right, so it scrolls at real-time speed whatever the
 * frame rate. While recording the bars are what the microphone hears (the controller keeps one per slice and says when a new one lands);
 * a silent room is a row of dots. Once the take is stopped the same bars are drawn still, fitted to the box, with the part already played
 * in full ink and the rest quiet.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { Easing, type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { VoiceController } from "./controller";
import { BAR_MS, BAR_PITCH, BAR_WIDTH, barCount, barsOf, fitHistory, REST } from "./level";

const HEIGHT = 22;

/**
 * The live strip of a take being recorded. It runs on the UI thread: a new bar is two writes to shared values (the bars, and the scroll
 * restarting), and the scroll between bars is one linear timing on the UI thread, so a busy JS thread cannot stutter it and no React render
 * is spent on a bar. One bar more than fits is kept, clipped at the right, so each new bar slides in rather than appearing.
 */
export function LiveWaveform({ controller }: { controller: VoiceController }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [count, setCount] = useState(30);
  const bars = useSharedValue<readonly number[]>(fitHistory(controller.levels(), 31));
  const scroll = useSharedValue(0);

  useEffect(() => {
    const draw = () => {
      bars.set(fitHistory(controller.levels(), count + 1));
      scroll.set(0);
      scroll.set(withTiming(1, { duration: BAR_MS, easing: Easing.linear }));
    };
    draw();
    return controller.onBar(draw);
  }, [controller, count, bars, scroll]);

  const onLayout = (e: LayoutChangeEvent) => {
    const n = barCount(e.nativeEvent.layout.width);
    if (n !== count) setCount(n);
  };
  const moving = useAnimatedStyle(() => ({ transform: [{ translateX: -BAR_PITCH * scroll.get() }] }));
  return (
    <View style={styles.strip} onLayout={onLayout} accessibilityRole="image" accessibilityLabel={t`Recording level`}>
      <Animated.View style={[styles.track, moving]}>
        {Array.from({ length: count + 1 }, (_, i) => (
          <LiveBar key={i} at={i} bars={bars} color={colors.text.primary} />
        ))}
      </Animated.View>
    </View>
  );
}

function LiveBar({ at, bars, color }: { at: number; bars: SharedValue<readonly number[]>; color: string }) {
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: bars.get()[at] ?? REST }] }));
  return <Animated.View style={[styles.bar, { backgroundColor: color }, style]} />;
}

/** The still picture of a stopped take: `played` is how much of it has been heard, 0 to 1. */
export function HeldWaveform({ controller, played }: { controller: VoiceController; played: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [count, setCount] = useState(30);
  const heights = barsOf(controller.levels(), count);
  const onLayout = (e: LayoutChangeEvent) => {
    const n = barCount(e.nativeEvent.layout.width);
    if (n !== count) setCount(n);
  };
  return (
    <Strip
      count={count}
      onLayout={onLayout}
      heights={heights}
      color={colors.text.tertiary}
      playedColor={colors.text.primary}
      played={played}
      label={t`Recording`}
    />
  );
}

function Strip({
  count,
  heights,
  color,
  playedColor,
  played = 0,
  onLayout,
  label,
}: {
  count: number;
  heights: readonly number[];
  color: string;
  playedColor?: string;
  played?: number;
  onLayout: (e: LayoutChangeEvent) => void;
  label: string;
}) {
  const through = Math.round(played * count);
  return (
    <View style={styles.strip} onLayout={onLayout} accessibilityRole="image" accessibilityLabel={label}>
      {Array.from({ length: count }, (_, i) => (
        <View
          key={i}
          style={[styles.bar, { backgroundColor: playedColor && i < through ? playedColor : color, transform: [{ scaleY: heights[i] ?? REST }] }]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flex: 1, height: HEIGHT, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: BAR_PITCH - BAR_WIDTH, overflow: "hidden" },
  bar: { width: BAR_WIDTH, height: HEIGHT, borderRadius: BAR_WIDTH / 2 },
  // the bars side by side from the left edge; the strip clips what scrolls past either side
  track: { position: "absolute", left: 0, top: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: BAR_PITCH - BAR_WIDTH },
});
