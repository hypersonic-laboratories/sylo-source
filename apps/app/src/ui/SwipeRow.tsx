/**
 * SwipeRow: one action under each edge of a row (after KyKu's SwipeRow).
 *
 *   <SwipeRow leading={checkNow} trailing={skip}>
 *     <Row … accessibilityActions={…} />        // the row keeps its own tap and VoiceOver element
 *   </SwipeRow>
 *
 * - A short swipe opens to an 84 pt tile; past 50% of the row (or projected there: offset + 0.2·v)
 *   letting go performs the action. Past 90% it rubber-bands; a side with no action resists (0.15×).
 * - Feedback in three steps: grey while nothing would happen, the action's colour once letting go
 *   would leave the tile open, and past half the row the tile rides with the row's edge and a light
 *   haptic says "armed" (once, on the frame it arms; the `commit` haptic).
 * - Letting go travels on `release` with the finger's velocity; under Reduce Motion it
 *   settles in ≤ 150 ms with no overshoot. A performed action throws the row to the edge, acts after
 *   160 ms and brings the row home (the row changes state; it doesn't leave).
 * - One row open at a time: opening one closes the last. A tap on an open row closes it.
 * - `activeOffsetX ±10`, `failOffsetY ±10`: a vertical scroll never becomes a swipe.
 * - Every action must also be reachable without the gesture: pass the same actions to the row as
 *   `accessibilityActions` (VoiceOver / TalkBack). Web has no swipe (SwipeRow.web.tsx).
 * - Rows live in a SwipeGroup: ONE native detector for the list (RNGH's intercepting detector), each
 *   row a virtual detector under it. Why: a native detector per row crashes RNGH 3.2 when a row
 *   mounts and unmounts before it reaches a window (a list re-keyed while its tab is off screen:
 *   the detector is recycled with a live observation and a reset module id, then asserts).
 *
 *   <SwipeGroup>{rows.map((r) => <SwipeRow key={r.id} …/>)}</SwipeGroup>
 *
 * Composition: View(measure) > Backdrop(start) · Backdrop(end) · VirtualGestureDetector >
 *   Animated.View(row) · Pressable(closer, while open)
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { I18nManager, Pressable, StyleSheet, View } from "react-native";
import { InterceptingGestureDetector, usePanGesture, useTapGesture, VirtualGestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { calmRelease, haptic, radius, spring, tween, useReducedMotion, useTheme } from "@/design";

import { Text } from "./Text";

export type SwipeTone = "you" | "neutral" | "danger";

export type SwipeAction = {
  /** Stable id (also the accessibility action's name). */
  key: string;
  /** "Check now" (short: it sits in an 84 pt tile). */
  label: string;
  icon: SymbolViewProps["name"];
  /** you: your blue (an act of yours) · neutral: ink · danger: red. Default 'neutral'. */
  tone?: SwipeTone;
  run: () => void;
};

export type SwipeRowProps = {
  /** Under the start edge (swipe toward the end). */
  leading?: SwipeAction;
  /** Under the end edge (swipe toward the start). */
  trailing?: SwipeAction;
  /** Off: the row is plain (no gesture). */
  enabled?: boolean;
  /**
   * Dev (headless): play a swipe through the same values a finger moves. `open` / `open-end`: rest
   * on the start / end tile; `arm`: held past half the row (the tile rides); `perform` / `perform-end`: let go past it.
   */
  dev?: "open" | "open-end" | "arm" | "perform" | "perform-end";
  children: ReactNode;
};

export const SWIPE_TILE = 84;
const ARM = 0.5;
const OPEN_AT = 0.6;
const RESIST = 0.15;
const BAND_AT = 0.9;
const PERFORM_DELAY = 160;

/** The open row (one at a time). */
let openRow: { id: number; close: () => void } | null = null;
let seq = 1;

export function SwipeRow({ leading, trailing, enabled = true, dev, children }: SwipeRowProps) {
  const reduced = useReducedMotion();
  const [id] = useState(() => seq++);
  // the edge whose tile is showing (1: the left one, -1: the right one), or 0 while the row is shut
  const [open, setOpen] = useState<0 | 1 | -1>(0);
  // the action just performed keeps its tile until the row is home (its own state may flip at once:
  // Skip becomes "Don't skip" before the row has slid back)
  const [held, setHeld] = useState<{ side: 1 | -1; action: SwipeAction } | null>(null);
  const x = useSharedValue(0);
  const width = useSharedValue(0);
  const start = useSharedValue(0);
  const armed = useSharedValue(0);
  // why a sign: "leading" is the start edge, which is the right one in RTL
  const dir = I18nManager.isRTL ? -1 : 1;
  const hasLead = !!leading;
  const hasTrail = !!trailing;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const release = () => setHeld(null);
  const home = (animate = true) => {
    const done = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(release);
    };
    x.set(animate ? (reduced ? withTiming(0, calmRelease, done) : withSpring(0, spring("settle"), done)) : 0);
    armed.set(0);
    if (!animate) setHeld(null);
  };
  const close = () => {
    home();
    setOpen(0);
    if (openRow?.id === id) openRow = null;
  };
  const markOpen = (side: 1 | -1) => {
    if (openRow && openRow.id !== id) openRow.close();
    openRow = { id, close };
    setOpen(side);
  };
  const markClosed = () => {
    setOpen(0);
    if (openRow?.id === id) openRow = null;
  };
  const perform = (side: 1 | -1) => {
    markClosed();
    // which edge was revealed: x > 0 shows the left one (start in LTR, end in RTL)
    const action = side * dir > 0 ? leading : trailing;
    if (action) setHeld({ side, action });
    timer.current = setTimeout(() => {
      action?.run();
      home();
    }, PERFORM_DELAY);
  };
  const armedHaptic = () => haptic("commit");
  const closeOthers = () => {
    if (openRow && openRow.id !== id) openRow.close();
  };

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (openRow?.id === id) openRow = null;
    },
    [id],
  );

  // dev: a scripted swipe (the simulator's own gestures need a person to allow them)
  useEffect(() => {
    if (!__DEV__ || !dev) return;
    const t = setTimeout(() => {
      const w = width.get() || 360;
      const toward = dev === "open-end" || dev === "perform-end" ? -dir : dir;
      if (dev === "open" || dev === "open-end") {
        x.set(withSpring(toward * SWIPE_TILE, spring("release")));
        markOpen(toward as 1 | -1);
      } else {
        armed.set(toward);
        haptic("commit");
        x.set(withTiming(toward * w * (dev === "arm" ? 0.62 : 1), tween(320)));
        if (dev === "perform" || dev === "perform-end") timer.current = setTimeout(() => perform(toward as 1 | -1), 320);
      }
    }, 1400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dev]);

  const pan = usePanGesture({
    enabled: enabled && (hasLead || hasTrail),
    activeOffsetX: [-10, 10],
    failOffsetY: [-10, 10],
    maxPointers: 1,
    onBegin: () => {
      "worklet";
      cancelAnimation(x);
    },
    onActivate: (e) => {
      "worklet";
      // the row stays glued to the finger from where it was caught (no jump)
      start.set(x.get() - e.translationX);
      scheduleOnRN(closeOthers);
    },
    onUpdate: (e) => {
      "worklet";
      const w = width.get() || 360;
      let v = start.get() + e.translationX;
      const leadSide = v * dir > 0;
      if ((leadSide && !hasLead) || (!leadSide && !hasTrail)) v *= RESIST;
      const lim = w * BAND_AT;
      const mag = Math.abs(v);
      if (mag > lim) v = Math.sign(v) * (lim + 40 * (1 - 1 / ((mag - lim) / 40 + 1)));
      x.set(v);
      const a = Math.abs(v) > w * ARM ? Math.sign(v) : 0;
      if (a !== armed.get()) {
        armed.set(a);
        if (a !== 0) scheduleOnRN(armedHaptic);
      }
    },
    onDeactivate: (e) => {
      "worklet";
      const w = width.get() || 360;
      const v = x.get();
      const projected = v + e.velocityX * 0.2;
      const side = projected > 0 ? 1 : -1;
      const has = side * dir > 0 ? hasLead : hasTrail;
      const go = (to: number) => (reduced ? withTiming(to, calmRelease) : withSpring(to, spring("release", { velocity: e.velocityX })));
      if (has && Math.abs(projected) > w * ARM) {
        armed.set(side);
        x.set(go(side * w));
        scheduleOnRN(perform, side);
      } else if (has && Math.abs(projected) > SWIPE_TILE * OPEN_AT) {
        armed.set(0);
        x.set(go(side * SWIPE_TILE));
        scheduleOnRN(markOpen, side);
      } else {
        armed.set(0);
        x.set(go(0));
        scheduleOnRN(markClosed);
      }
    },
  });

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  // the left edge's action shows when the row moves right (x > 0), the right edge's when it moves left
  const left = held?.side === 1 ? held.action : dir > 0 ? leading : trailing;
  const right = held?.side === -1 ? held.action : dir > 0 ? trailing : leading;

  return (
    <View onLayout={(e) => width.set(e.nativeEvent.layout.width)}>
      {left ? <Backdrop action={left} side={1} x={x} armed={armed} onPress={() => runOpen(left)} /> : null}
      {right ? <Backdrop action={right} side={-1} x={x} armed={armed} onPress={() => runOpen(right)} /> : null}
      <VirtualGestureDetector gesture={pan}>
        <Animated.View style={rowStyle}>{children}</Animated.View>
      </VirtualGestureDetector>
      {/* a tap on the row that is left closes it; the tile's own width stays free, or the tile could never be pressed */}
      {open !== 0 ? (
        <Pressable
          onPress={close}
          style={[StyleSheet.absoluteFill, open > 0 ? { left: SWIPE_TILE } : { right: SWIPE_TILE }]}
          accessible={false}
          importantForAccessibility="no"
        />
      ) : null}
    </View>
  );

  function runOpen(action: SwipeAction | undefined) {
    close();
    action?.run();
  }
}

/**
 * The list's one native gesture detector; its SwipeRows attach to it as virtual detectors.
 * It carries a disabled tap with a worklet callback only so it starts in Reanimated mode: without
 * one it would switch modes when the first row registers, and that remounts every row once.
 */
export function SwipeGroup({ children }: { children: ReactNode }) {
  const idle = useTapGesture({
    enabled: false,
    onActivate: () => {
      "worklet";
    },
  });
  return (
    <InterceptingGestureDetector gesture={idle}>
      <View>{children}</View>
    </InterceptingGestureDetector>
  );
}

/** The colour and ink of an action's tile. */
function useToneColors(tone: SwipeTone) {
  const { colors } = useTheme();
  if (tone === "you") return { bg: colors.bubble.meBg, ink: colors.bubble.meText };
  if (tone === "danger") return { bg: colors.status.dangerSolid, ink: "#FFFFFF" };
  return { bg: colors.bg.inverse, ink: colors.text.inverse };
}

/**
 * What a swipe reveals: grey while letting go would do nothing, the action's colour once it would
 * stay open, and past half the row the tile rides with the row's edge.
 */
function Backdrop({
  action,
  side,
  x,
  armed,
  onPress,
}: {
  action: SwipeAction;
  side: 1 | -1;
  x: SharedValue<number>;
  armed: SharedValue<number>;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const tone = useToneColors(action.tone ?? "neutral");
  // 0: grey · 1: the action's colour (it would stay open, or it's armed)
  const lit = useSharedValue(0);
  // 1: the tile rides with the row's edge (armed)
  const ride = useSharedValue(0);
  useAnimatedReaction(
    () => x.get() * side >= SWIPE_TILE * OPEN_AT,
    (on, was) => {
      if (on !== was) lit.set(withTiming(on ? 1 : 0, tween(150)));
    },
  );
  useAnimatedReaction(
    () => armed.get() === side,
    (on, was) => {
      if (on !== was) ride.set(withSpring(on ? 1 : 0, spring("snap")));
    },
  );

  const wrap = useAnimatedStyle(() => {
    const shown = Math.max(0, x.get() * side);
    return { width: shown, opacity: shown > 0.5 ? 1 : 0 };
  });
  const fill = useAnimatedStyle(() => ({ opacity: lit.get() }));
  const tile = useAnimatedStyle(() => {
    const shown = Math.max(0, x.get() * side);
    // at rest the tile sits at the outer edge; armed, it rides next to the row's edge
    const shift = Math.max(0, shown - SWIPE_TILE) * ride.get();
    return { transform: [{ translateX: side * shift }] };
  });
  const greyInk = useAnimatedStyle(() => ({ opacity: 1 - lit.get() }));
  const toneInk = useAnimatedStyle(() => ({ opacity: lit.get() }));

  return (
    <Animated.View pointerEvents="box-none" style={[styles.backdrop, side > 0 ? styles.left : styles.right, { backgroundColor: colors.bg.sunken }, wrap]}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tone.bg }, fill]} />
      <Animated.View style={[styles.tileSlot, side > 0 ? styles.left : styles.right, tile]}>
        <Pressable onPress={onPress} accessible={false} importantForAccessibility="no" style={styles.tile}>
          <View>
            <Animated.View style={[styles.tileInk, greyInk]}>
              <SymbolView name={action.icon} size={15} weight="semibold" tintColor={colors.text.secondary} />
              <Text variant="caption.strong" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: colors.text.secondary }}>
                {action.label}
              </Text>
            </Animated.View>
            <Animated.View style={[styles.tileInk, StyleSheet.absoluteFill, toneInk]}>
              <SymbolView name={action.icon} size={15} weight="semibold" tintColor={tone.ink} />
              <Text variant="caption.strong" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: tone.ink }}>
                {action.label}
              </Text>
            </Animated.View>
          </View>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: "absolute", top: 2, bottom: 2, overflow: "hidden", borderRadius: radius.row, borderCurve: "continuous" },
  left: { left: 0 },
  right: { right: 0 },
  tileSlot: { position: "absolute", top: 0, bottom: 0, width: SWIPE_TILE },
  tile: { flex: 1, alignItems: "center", justifyContent: "center" },
  tileInk: { alignItems: "center", justifyContent: "center", gap: 3 },
});
