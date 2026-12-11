/**
 * Pull-to-poke: pull Today down and Sylo's pod window peeks in from the
 * top edge, under the status bar, rising with the pull. At 72 pt it arms: one `commit` haptic, a
 * small hop, and a note with real status ("Last read 9:41 AM"). Let go armed and the day is read
 * again ("Reading your day…") while the window stays; then it slides back up. Let go short and it
 * just follows the bounce home.
 *
 *         ╭───╮      ← from the top edge, top-centre (the Duo's island is on the side, so never
 *         │ ⦿ │         "from the island"; on iPhone it's below it)
 *         ╰───╯  Last read 9:41 AM
 *
 * - iOS only: the bounce gives the pull (contentOffset past its resting value). Android keeps the
 *   system RefreshControl (its overscroll never goes past the top); the web has no pull.
 * - Today draws its own title in its content (TabTitle), so the page has no system inset and rests at offset 0 on iOS as on Android: a pull
 *   is just a negative offset. The same handler tells the page's header fade how far it has scrolled (`edge`).
 * - Finger-coupled, so never lagged: the window's travel is the pull itself, on the UI
 *   thread. The arm fires once, from `useAnimatedReaction`, while the finger is down (rule 3).
 * - Tens a day, so no overshoot: the hop is `snap`, 4 pt. Reduce Motion: the window
 *   still follows the finger (gestures stay 1:1), with no tilt and no hop.
 * - Truthful presence: arming sets `pullArmed`, which the store reads as listening.
 * - The read itself has a plain path too: the summary's accessibility action (TodayScreen).
 *
 * Composition: View(absolute, top = safe area, clips the edge) > Animated(window: travel, tilt,
 *   hop) > SyloPresence · Animated(note)
 */
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { haptic, radius, spring, tween, useReducedMotion, useTheme } from "@/design";
import { scrollProgress } from "@/nav/tab-edge";
import { SyloPresence, usePresence } from "@/presence";
import { Text } from "@/ui";

/** Pull distance that arms the read. */
export const PULL_ARM = 72;
const WINDOW = 40;
/** How far below the edge the window settles once fully in. */
const DROP = 10;

export type PullPoke = {
  /** Attach to the Animated.ScrollView's `onScroll`. */
  onScroll: ReturnType<typeof useAnimatedScrollHandler>;
  /** 0 … 1 (and past): how far the pull has gone toward the arm. */
  progress: SharedValue<number>;
  /** 1 while armed or reading. */
  held: SharedValue<number>;
  /**
   * Dev (headless): a scripted pull through the same values: down past the line (it arms), held,
   * let go (the read runs). iOS clamps a programmatic scroll at the top, so the script moves the
   * pull itself, not the page.
   */
  devPlay: () => () => void;
};

/**
 * The pull, measured on the UI thread. `onRelease` runs (on JS) when the finger lets go armed.
 * `enabled: false` (sealed, the web, Android): nothing measures and nothing arms.
 */
export function usePullPoke({ enabled, onRelease, edge }: { enabled: boolean; onRelease: () => void; edge?: SharedValue<number> }): PullPoke {
  const dragging = useSharedValue(0);
  const progress = useSharedValue(0);
  const armed = useSharedValue(0);
  const held = useSharedValue(0);
  const release = useRef(onRelease);
  useEffect(() => {
    release.current = onRelease;
  });

  const arm = () => {
    haptic("commit");
    usePresence.getState().setUI({ pullArmed: true });
  };
  const disarm = () => usePresence.getState().setUI({ pullArmed: false });
  const letGo = () => {
    usePresence.getState().setUI({ pullArmed: false });
    release.current();
  };

  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      const y = e.contentOffset.y;
      if (edge) edge.set(scrollProgress(y));
      if (!enabled) return;
      progress.set(Math.max(0, -y) / PULL_ARM);
    },
    onBeginDrag: () => {
      dragging.set(1);
    },
    onEndDrag: () => {
      dragging.set(0);
      if (armed.get() === 1) {
        armed.set(0);
        scheduleOnRN(letGo);
      }
    },
  });

  // arm once while the finger is down; going back above the line disarms (no haptic)
  useAnimatedReaction(
    () => (dragging.get() === 1 && progress.get() >= 1 ? 1 : 0),
    (now, was) => {
      if (now === was || !enabled) return;
      if (now === 1 && armed.get() === 0) {
        armed.set(1);
        held.set(1);
        scheduleOnRN(arm);
      } else if (now === 0 && armed.get() === 1 && dragging.get() === 1) {
        armed.set(0);
        held.set(0);
        scheduleOnRN(disarm);
      }
    },
  );

  const devPlay = () => {
    const timers = [
      setTimeout(() => {
        dragging.set(1);
        progress.set(withTiming(1.2, tween(600)));
      }, 0),
      setTimeout(() => {
        dragging.set(0);
        progress.set(withTiming(0, tween(300)));
        if (armed.get() === 1) {
          armed.set(0);
          letGo();
        }
      }, 1700),
    ];
    return () => timers.forEach(clearTimeout);
  };

  return { onScroll, progress, held, devPlay };
}

/** The peeking window and its note. `reading`: the read is running (the window stays). */
export function PullPokeView({ poke, reading, note }: { poke: PullPoke; reading: boolean; note: string }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const hop = useSharedValue(0);
  // 1 while armed or reading: the window stays in after the bounce has gone home
  const stay = useSharedValue(0);
  // why the shared values on their own: a worklet that reads `poke.held` captures the whole object,
  // scroll handler and all, which the worklet runtime can't copy (a warning on every mount)
  const { held, progress } = poke;

  // armed: in it stays, with one hop (up 4 pt and back on `snap`: tens a day, so no overshoot);
  // disarmed or done: back up behind the edge
  useAnimatedReaction(
    () => held.get(),
    (h, was) => {
      if (h === 1 && was !== 1) {
        stay.set(1);
        if (!reduced) hop.set(withSequence(withTiming(-4, tween(110)), withSpring(0, spring("snap"))));
      } else if (h === 0 && was === 1) stay.set(withTiming(0, tween(300)));
    },
  );

  // a read ending lets go of the window (one that never started too: nothing holds it)
  useEffect(() => {
    if (!reading) held.set(0);
  }, [reading, held]);

  const travel = useAnimatedStyle(() => {
    const p = Math.min(1, progress.get());
    const shown = Math.max(p, stay.get());
    const y = -(WINDOW + 6) + (WINDOW + 6 + DROP) * shown;
    return { transform: [{ translateY: y + hop.get() }, { rotate: reduced ? "0deg" : `${-8 * p}deg` }] };
  });
  const noteStyle = useAnimatedStyle(() => ({ opacity: withTiming(held.get() === 1 ? 1 : 0, tween(150)) }));

  return (
    <View
      pointerEvents="none"
      style={[styles.edge, { top: insets.top }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <Animated.View style={[styles.window, travel]}>
        <SyloPresence size={WINDOW} live={false} glow={false} accessibilityLabel="" />
      </Animated.View>
      <Animated.View style={[styles.note, { backgroundColor: colors.bg.surfaceRaised, borderColor: colors.border.subtle }, noteStyle]}>
        <Text variant="footnote" style={styles.noteText} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {note}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // the edge the window peeks from: just under the status bar; it clips what's above it
  edge: { position: "absolute", left: 0, right: 0, height: WINDOW + DROP + 44, overflow: "hidden", alignItems: "center" },
  // rotate about the bottom, as KyKu's watching presence does (−8° at full pull)
  window: { width: WINDOW, height: WINDOW, transformOrigin: "bottom" },
  note: {
    marginTop: DROP + 6,
    paddingHorizontal: 10,
    minHeight: 26,
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  noteText: { fontWeight: "500" },
});
