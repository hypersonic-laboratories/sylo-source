/**
 * StepMascot: the onboarding companion, front and centre above a step's heading (the sign-in steps, the fine print): large, on its pale
 * plate in either theme, and the one thing the step's own reactions move (the head follows the caret by a degree or two, a small steady
 * lift while you type, hands over its eyes while a secret is typed: Perch, presence/cover.ts). Sized by the window's height so a small phone keeps room for the field
 * under the keyboard.
 *
 *   <StepMascot tilt={tilt} hop={hop} mood={mood} />
 *   <StepMascot tilt={tilt} badge={<Shield />} />
 */
import { type ReactNode, useEffect } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from "react-native-reanimated";

import { duration, ease, ms } from "@/design";
import type { Mood } from "@/presence";

import { Perch } from "./Perch";

/** The largest the companion is drawn (pt): past it the clip, 384 px at 3x, goes soft. */
export const MASCOT_MAX = 160;
const MASCOT_MIN = 104;

/** The companion's size for this window: 18% of its height, between the smallest phone and the largest the clip holds. */
export function useMascotSize(): number {
  const { height } = useWindowDimensions();
  return Math.round(Math.min(MASCOT_MAX, Math.max(MASCOT_MIN, height * 0.18)));
}

/** How high the companion rises while someone types (pt): a small, steady lift that eases back when they stop, never a hop per character. */
export const LIFT = 3;

/** How far its head turns along the field as the caret moves (degrees each way): the whole window turns about its bottom edge, so a degree or two is plenty at this size. */
export const GAZE = 2;

/** The quizzical tilt for a problem (degrees): once, and held a moment. */
export const QUIZ = -4;

/** How much smaller the companion draws while a field has the keyboard: the page lifts to keep the field clear, and its top stays on screen. */
export const TUCK = 0.14;

/** The room kept under a plate for its line (14 gap, the line, some air) above the Continue that rides the keyboard: the page lifts by no more than that. */
export const KEY_CLEAR = 48;

/** Typing lifts the companion a little and keeps it there while the keys keep coming; it eases back down a moment after the last (none under Reduce Motion). */
export function nudgeMascot(hop: SharedValue<number>, reduced: boolean) {
  if (reduced) return;
  hop.set(
    withSequence(
      withTiming(-LIFT, { duration: ms(duration.fast), easing: ease.out }),
      withDelay(ms(600), withTiming(0, { duration: ms(duration.emphasis), easing: ease.inOut })),
    ),
  );
}

export function StepMascot({
  tilt,
  hop,
  mood,
  rise,
  badge,
  size,
  tucked,
}: {
  tilt: SharedValue<number>;
  hop?: SharedValue<number>;
  mood?: Mood;
  /** Drops in a little on arrival (the first step only). */
  rise?: boolean;
  /** A mark on its lower corner (the fine print's shield). */
  badge?: ReactNode;
  size?: number;
  /** A field has the keyboard: it draws a little smaller from its bottom edge, so the lift that keeps the field clear never takes its top under the clock. */
  tucked?: boolean;
}) {
  const fit = useMascotSize();
  const dim = size ?? fit;
  const tuck = useSharedValue(0);
  useEffect(() => {
    tuck.set(withTiming(tucked ? 1 : 0, { duration: ms(duration.quick), easing: ease.out }));
  }, [tucked, tuck]);
  const tuckStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 - TUCK * tuck.get() }] }));
  return (
    <View style={[styles.row, { height: dim }]}>
      <Animated.View style={[{ width: dim, height: dim, transformOrigin: "50% 100%" }, tuckStyle]}>
        <Perch tilt={tilt} hop={hop} size={dim} mood={mood} rise={rise} peek={0.12} riseDelay={120} />
        {badge ? <View style={styles.badge}>{badge}</View> : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "center", marginBottom: 14 },
  badge: { position: "absolute", right: -8, bottom: -4 },
});
