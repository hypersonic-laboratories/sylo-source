/**
 * The timeline under the story: the whole history as quiet bars (facts a day), the picked period shaded on it, a play button and a playhead.
 * Drag anywhere on it to move through time; the graph below follows. Play runs it from the first fact to the end of the picked period.
 *
 *   ( ▶ )  ▁▁▂▁▁▃▂▁▁▂▄▂▁▁▃▅▂▁▁▂▁▃▂▁▁▂▁
 *          ─────────────────●──────
 *          Mar     May     Jul     Sep     Now
 *
 * The bars are drawn once for the history (the memo is on the bars and the size), so a frame of play or a drag moves only the playhead, the
 * shaded part and the fill under the bars it has passed. All three move by transforms of one value: it follows `at`, and during a play it glides on its
 * own from `glide.from` to `glide.to` at the play's speed, so the playhead travels smoothly while the screen above draws only a day at a time.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { memo, useEffect, useMemo, useState } from "react";
import { type GestureResponderEvent, type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Rect } from "react-native-svg";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { barHeights } from "./aggregate";

const BAR_H = 32;
const GAP = 1;
/** The share of the history from which the picked period is the whole of it. */
const WHOLE = 0.85;

const Bars = memo(function Bars({ heights, width, color, opacity }: { heights: readonly number[]; width: number; color: string; opacity: number }) {
  const slot = width / Math.max(1, heights.length);
  return (
    <Svg width={width} height={BAR_H} style={styles.bars}>
      {heights.map((h, i) => (
        <Rect
          key={i}
          x={i * slot + GAP / 2}
          y={BAR_H - Math.max(2, Math.round(h * BAR_H))}
          width={Math.max(1.5, slot - GAP)}
          height={Math.max(2, Math.round(h * BAR_H))}
          rx={1}
          fill={color}
          fillOpacity={h === 0 ? opacity * 0.45 : opacity}
        />
      ))}
    </Svg>
  );
});

export type TimelineProps = {
  bars: readonly number[];
  /** The cursor and the picked period on the timeline, 0 to 1. */
  at: number;
  band: readonly [number, number];
  marks: readonly string[];
  playing: boolean;
  onPlay: () => void;
  onScrub: (f: number) => void;
  /** A screen reader's way along: the period before (-1) or after (1). */
  onStep: (k: number) => void;
  /** What the picked period is, for the one spoken value. */
  valueText: string;
  /** A play's run, 0 to 1 on the timeline, with when it started and how long it takes (performance.now ms): the playhead glides along it. */
  glide?: { from: number; to: number; start: number; length: number } | null;
};

export const Timeline = memo(function Timeline({ bars, at, band, marks, playing, onPlay, onScrub, onStep, valueText, glide }: TimelineProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [w, setW] = useState(0);
  const heights = useMemo(() => barHeights(bars), [bars]);
  const set = (e: GestureResponderEvent) => {
    if (w > 0) onScrub(Math.max(0, Math.min(1, e.nativeEvent.locationX / w)));
  };
  // where the playhead is, 0 to 1: `at` when nothing plays (a drag, a rest, a pause, the end); a play's run on its own, from where the run is now
  const k = useSharedValue(at);
  useEffect(() => {
    if (glide) return;
    cancelAnimation(k);
    k.set(at);
  }, [at, glide, k]);
  useEffect(() => {
    if (!glide) return;
    const gone = Math.min(1, Math.max(0, (performance.now() - glide.start) / glide.length));
    k.set(glide.from + (glide.to - glide.from) * gone);
    k.set(withTiming(glide.to, { duration: Math.max(0, glide.length * (1 - gone)), easing: Easing.linear }));
  }, [glide, k]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: Math.max(0, Math.min(1, k.get())) * w }] }));
  // the filled rail: full width, scaled from its start
  const railFill = useAnimatedStyle(() => {
    const f = Math.max(0, Math.min(1, k.get()));
    return { transform: [{ translateX: ((f - 1) * w) / 2 }, { scaleX: f }] };
  });
  // the passed bars: a clip slid in from the left over bars slid back by as much, so the bars stay put and the clip's edge moves
  const passedClip = useAnimatedStyle(() => ({ transform: [{ translateX: (Math.max(0, Math.min(1, k.get())) - 1) * w }] }));
  const passedBars = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - Math.max(0, Math.min(1, k.get()))) * w }] }));
  return (
    <View style={styles.row}>
      <PressableScale
        onPress={onPlay}
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={playing ? t`Pause` : t`Play the growth`}
        accessibilityHint={t`Runs the timeline from the first fact to the end of the period`}
        style={[styles.play, { backgroundColor: colors.accent.subtle }]}
      >
        <SymbolView
          name={playing ? { ios: "pause.fill", android: "pause", web: "pause" } : { ios: "play.fill", android: "play_arrow", web: "play_arrow" }}
          size={16}
          tintColor={colors.accent.text}
        />
      </PressableScale>
      <View style={styles.grow}>
        <View
          onLayout={(e: LayoutChangeEvent) => setW(Math.floor(e.nativeEvent.layout.width))}
          style={styles.touch}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={set}
          onResponderMove={set}
          // a drag along the timeline is the timeline's: the page's scroll does not take it back
          onResponderTerminationRequest={() => false}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t`Timeline`}
          accessibilityValue={{ text: valueText }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === "increment" ? 1 : -1)}
        >
          {w > 0 ? (
            <View pointerEvents="none" style={styles.fillAll}>
              {/* a period that is nearly the whole history (a year on a first month) shades nothing: the track is the period */}
              {band[1] - band[0] < WHOLE ? (
                <View
                  style={[
                    styles.band,
                    {
                      left: band[0] * w,
                      width: Math.max(5, (band[1] - band[0]) * w),
                      backgroundColor: colors.accent.subtle,
                      borderColor: colors.accent.border,
                    },
                  ]}
                />
              ) : null}
              <Bars heights={heights} width={w} color={colors.text.tertiary} opacity={0.2} />
              <Animated.View style={[styles.passed, { width: w }, passedClip]}>
                <Animated.View style={[styles.slide, passedBars]}>
                  <Bars heights={heights} width={w} color={colors.accent.solid} opacity={0.34} />
                </Animated.View>
              </Animated.View>
              <View style={[styles.rail, { backgroundColor: colors.border.default }]} />
              <Animated.View style={[styles.railDone, { width: w, backgroundColor: colors.accent.solid }, railFill]} />
              <Animated.View style={[styles.knob, { left: -9, backgroundColor: colors.accent.solid, borderColor: colors.bg.sheet }, knob]} />
            </View>
          ) : null}
        </View>
        <View style={styles.marks} pointerEvents="none">
          {marks.map((m, i) => (
            <Text key={`${i}:${m}`} variant="caption" color="tertiary" style={styles.tabular}>
              {m}
            </Text>
          ))}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  grow: { flex: 1 },
  play: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", marginTop: 8 },
  touch: { height: BAR_H + 24, justifyContent: "flex-end", cursor: "pointer" } as object,
  fillAll: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
  bars: { position: "absolute", left: 0, top: 4 },
  band: { position: "absolute", top: 0, height: BAR_H + 8, borderRadius: 5, borderWidth: StyleSheet.hairlineWidth },
  passed: { position: "absolute", left: 0, top: 4, height: BAR_H, overflow: "hidden" },
  slide: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
  rail: { position: "absolute", left: 0, right: 0, top: BAR_H + 14, height: 2, borderRadius: 1 },
  railDone: { position: "absolute", left: 0, top: BAR_H + 14, height: 2, borderRadius: 1 },
  knob: { position: "absolute", top: BAR_H + 6, width: 18, height: 18, borderRadius: 9, borderWidth: 3 },
  marks: { flexDirection: "row", justifyContent: "space-between", marginTop: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
