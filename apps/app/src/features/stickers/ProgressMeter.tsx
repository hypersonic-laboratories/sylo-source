/**
 * The collection's progress, drawn: a bar (the celebration's pack line, each shelf of the book, the book's header) filling from a count to
 * a count (./progress.ts `Count`) on spring `plush`, with the number beside it climbing on the same beat.
 *
 *   ▕██████░░░░▏ Memory pack: 3 of 10       <ProgressBar count={c} />   + useClimbing(c) for the words
 *
 * - Everything moves on the UI thread (a shared value per meter); the number is the one thing the JS thread hears, a handful of times as
 *   it climbs.
 * - `delay`: the celebration starts the fill as its card settles; the book as it opens.
 * - Reduce Motion: no fill and no climbing: the meter and the number are at the new count from the first frame.
 * - Decorative to a screen reader: the words beside it (or the card's announcement) say the count.
 */
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withDelay, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { ms, spring, useReducedMotion, useTheme } from "@/design";

import type { Count } from "./progress";

/** The count shown now, as a shared value: at `from`, then springing to `to` after `delay` (at `to` at once under Reduce Motion). */
function useCountValue(count: Count, delay: number) {
  const reduced = useReducedMotion();
  const value = useSharedValue(reduced ? count.to : count.from);
  useEffect(() => {
    if (reduced) {
      value.set(count.to);
      return;
    }
    value.set(withDelay(ms(delay), withSpring(count.to, spring("plush"))));
    // a later change (a sticker earned while the book is open) springs on from wherever it is
  }, [count.to, delay, reduced, value]);
  return value;
}

/** The number to write beside a meter: `from`, climbing to `to` with the fill (at `to` at once under Reduce Motion). */
export function useClimbing(count: Count, delay = 0): number {
  const value = useCountValue(count, delay);
  const [shown, setShown] = useState(() => Math.round(value.get()));
  useAnimatedReaction(
    // the spring overshoots a little: the number never reads past the count, or below where it began
    () => Math.round(Math.min(count.to, Math.max(count.from, value.get()))),
    (now, before) => {
      if (now !== before) scheduleOnRN(setShown, now);
    },
  );
  return shown;
}

export function ProgressBar({ count, delay = 0, height = 4, width }: { count: Count; delay?: number; height?: number; width?: number }) {
  const { colors } = useTheme();
  const value = useCountValue(count, delay);
  const of = count.of;
  const fill = useAnimatedStyle(() => ({ width: `${Math.min(100, Math.max(0, of > 0 ? (value.get() / of) * 100 : 0))}%` }));
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[styles.track, { height, borderRadius: height / 2, backgroundColor: colors.accent.subtle }, width === undefined ? styles.stretch : { width }]}
    >
      <Animated.View style={[styles.fill, { borderRadius: height / 2, backgroundColor: colors.accent.solid }, fill]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { overflow: "hidden" },
  stretch: { alignSelf: "stretch" },
  fill: { position: "absolute", top: 0, bottom: 0, start: 0 },
});
