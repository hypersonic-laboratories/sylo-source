/**
 * Perch: the onboarding companion, drawn on its pale plate in dark mode too (never on black), perched (StepMascot: or centred and large)
 * over the top edge of the thing you're typing into
 * (the companion perches beside the field and follows the caret). It is rendered *behind* the
 * field (the host draws the field after it), so its feet tuck a few pt behind the field's top edge.
 *
 *   const tilt = useSharedValue(0); const hop = useSharedValue(0);
 *   <Perch tilt={tilt} hop={hop} rise style={{ position: 'absolute', end: 20, top: -36 }} />
 *
 * The interim rig has no head bone, so head turns are the closest honest thing: the whole
 * pod window rotates about its bottom centre (the ledge), on `follow` for caret-follow and `plush`
 * for the body. Truth: idle while you type, pleased only after a real verification.
 * Decorative for VoiceOver: the field next to it carries the meaning.
 * The rise always ends in its place: if the spring hasn't brought it there by the time it would have settled (frames that came
 * seldom), it is put there (./perch-rise).
 */
import { useEffect } from "react";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { duration, ease, ms, springs, useReducedMotion, type ViewStyleProp } from "@/design";
import { type Mood, SyloPresence } from "@/presence";

import { RISE_REST, riseSettledAfter } from "./perch-rise";

export type PerchProps = {
  /** Head tilt in degrees (negative = toward the start edge). */
  tilt: SharedValue<number>;
  /** Vertical offset in pt (negative = up), e.g. a hop on success. */
  hop?: SharedValue<number>;
  size?: number;
  mood?: Mood;
  /** Peek up from behind the ledge on mount (the first step only). */
  rise?: boolean;
  /** ms before the rise starts (lets the native push land first). */
  riseDelay?: number;
  /** How far behind the ledge it starts, as a share of its size (a centred hero only drops in a little). */
  peek?: number;
  style?: ViewStyleProp;
};

export function Perch({ tilt, hop, size = 60, mood = "idle", rise = false, riseDelay = 420, peek = 0.7, style }: PerchProps) {
  const reduced = useReducedMotion();
  // why: starts 70% sunk behind the ledge, so the rise reads as "peeks up", not "appears"
  const sink = useSharedValue(rise && !reduced ? size * peek : 0);
  const fade = useSharedValue(rise ? 0 : 1);
  const fallbackHop = useSharedValue(0);
  const lift = hop ?? fallbackHop;

  useEffect(() => {
    if (!rise) return;
    const fadeFor = ms(reduced ? duration.crossfade : duration.fast);
    // RM: no travel, the opacity still explains that someone arrived
    fade.set(withDelay(ms(riseDelay), withTiming(1, { duration: fadeFor, easing: ease.out, reduceMotion: ReduceMotion.Never })));
    if (!reduced) sink.set(withDelay(ms(riseDelay), withSpring(0, springs.plush)));
    // why: the spring moves only as frames are drawn; where they come seldom (a tab in the background, a busy first second) it was left
    // most of the way down, a sliver of head over the ledge, or not faded in at all. By the clock, once the rise would have settled
    // (./perch-rise), it is put in its place: at full frames it is there already, so nothing you'd see moves
    const settled = ms(riseDelay) + Math.max(fadeFor, ms(riseSettledAfter(reduced ? 0 : size * peek, springs.plush)));
    const timer = setTimeout(() => {
      if (Math.abs(sink.get()) <= RISE_REST && fade.get() >= 1) return;
      cancelAnimation(sink);
      cancelAnimation(fade);
      sink.set(0);
      fade.set(1);
    }, settled);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const body = useAnimatedStyle(() => ({
    opacity: fade.get(),
    transform: [{ translateY: sink.get() + lift.get() }, { rotate: `${tilt.get()}deg` }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      // why: pivot at the ledge (bottom centre), so a tilt leans from behind the field like a head
      style={[{ width: size, height: size, transformOrigin: "50% 100%" }, style, body]}
    >
      {/* no glow: on a sign-in surface the field's focus ring is the one light */}
      <SyloPresence size={size} mood={mood} glow={false} plate accessibilityLabel="" />
    </Animated.View>
  );
}
