/**
 * Slider: one value on a track, moved by a finger. The value is a shared value, so what follows it (a preview's veil) is drawn on the UI thread as
 * the thumb moves, and React draws again only when the slider reports a step or a release.
 *
 *   const dim = useSharedValue(0.6);
 *   <Slider label="Dim" value={dim} min={0} max={0.94} floor={0.58} onStep={replan} onRelease={replan} />
 *
 * - `floor`: the least the thumb may rest at, where that is more than `min` (a picture's readable minimum). The track below it is drawn as a quiet
 *   stop: the thumb simply does not go there. A floor that rises past the thumb takes the thumb with it.
 * - Drag along the track from anywhere on it (the thumb goes to the finger and follows, 1:1; nothing eases under a finger), or press it once and
 *   the thumb goes there. A finger that moves up or down instead scrolls the page: the slider takes only a sideways move. The press is a tap
 *   gesture, read where the gesture reads its drags: a press handler's own place is the touched child's on a phone (the thumb's, not the
 *   track's), and a browser's click has none at all, which set the value to no number at every click and after every mouse drag.
 * - `onStep(value)`: called as the thumb crosses one of `steps` even marks (a threshold, never every frame), and `onRelease(value)` when it is let go.
 * - A tick when the thumb meets the floor or an end, once a meeting.
 * - Accessibility: an adjustable control with its name and its value as a share of the way ("40%", or what `valueText` makes of it), which
 *   follows the thumb however it was moved (a finger, a key, or whoever holds `value`); a screen reader's swipe up or down moves it a tenth. On
 *   the web it takes focus and the arrows move it (Home and End go to its ends).
 * - Reduce Motion: the thumb does not grow under a press; everything else is the finger's own movement.
 */
import { useEffect, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { elevation, haptic, radius, spring, useReducedMotion, useTheme } from "@/design";

const THUMB = 24;
const TRACK = 4;
/** The touch target's height. */
const HIT = 44;
const WEB = Platform.OS === "web";

export function Slider({
  label,
  value,
  min,
  max,
  floor = min,
  steps = 40,
  disabled = false,
  onStep,
  onRelease,
  valueText,
  testID,
}: {
  /** The control's name, for a screen reader. */
  label: string;
  value: SharedValue<number>;
  min: number;
  max: number;
  floor?: number;
  steps?: number;
  disabled?: boolean;
  onStep?: (value: number) => void;
  onRelease?: (value: number) => void;
  /** What a screen reader is told the value is, from the share of the way (0 to 100): a time of day in place of "40%". */
  valueText?: (share: number) => string;
  testID?: string;
}) {
  const { colors, scheme } = useTheme();
  const reduced = useReducedMotion();
  const least = Math.min(max, Math.max(min, floor));
  const span = Math.max(1e-9, max - min);

  const width = useSharedValue(0);
  const lo = useSharedValue(least);
  const from = useSharedValue(0);
  const lift = useSharedValue(1);
  const dragging = useSharedValue(0);
  const onLayout = (e: LayoutChangeEvent) => width.set(e.nativeEvent.layout.width);

  // what a screen reader is told: the share of the way, moved by steps and releases, never by frames
  const [share, setShare] = useState(() => Math.round(((value.get() - min) / span) * 100));
  const tell = (v: number) => {
    if (Number.isFinite(v)) setShare(Math.round(((v - min) / span) * 100));
  };
  // and when the thumb was moved by whoever holds the value (a reset, a floor that moved it, a suggestion applied): a whole share, not a frame
  useAnimatedReaction(
    () => (dragging.get() ? -1 : Math.round(((value.get() - min) / span) * 100)),
    (now, before) => {
      if (now >= 0 && now !== before) scheduleOnRN(setShare, now);
    },
  );

  // a floor that rose past the thumb takes it along. Held on the UI thread, where the value is: read from JavaScript it may still be the one before
  // a change its holder made in this same moment (a phone applies those on the UI thread, a moment later), and the thumb would be put back
  useEffect(() => {
    lo.set(least);
  }, [least, lo]);
  useAnimatedReaction(
    () => lo.get(),
    (floorNow) => {
      if (value.get() < floorNow) value.set(floorNow);
    },
  );

  const step = (v: number) => {
    tell(v);
    onStep?.(v);
  };
  const release = (v: number) => {
    tell(v);
    onRelease?.(v);
  };
  const tick = () => haptic("select");

  const pan = usePanGesture({
    enabled: !disabled,
    maxPointers: 1,
    // a sideways move is the slider's; a move up or down is the page's scroll
    activeOffsetX: [-6, 6],
    failOffsetY: [-12, 12],
    onActivate: (e) => {
      "worklet";
      const run = Math.max(1, width.get() - THUMB);
      // a drag that began on the track away from the thumb: the thumb goes to where the finger came down, then follows
      const at = ((value.get() - min) / span) * run + THUMB / 2;
      const down = e.x - e.translationX;
      if (Math.abs(down - at) > THUMB) {
        const to = min + (Math.min(run, Math.max(0, down - THUMB / 2)) / run) * span;
        value.set(Math.min(max, Math.max(lo.get(), to)));
      }
      from.set(value.get());
      dragging.set(1);
      if (!reduced) lift.set(withSpring(1.12, spring("snap")));
    },
    onUpdate: (e) => {
      "worklet";
      const run = Math.max(1, width.get() - THUMB);
      const to = from.get() + (e.translationX / run) * span;
      value.set(Math.min(max, Math.max(lo.get(), to)));
    },
    onDeactivate: () => {
      "worklet";
      dragging.set(0);
      scheduleOnRN(release, value.get());
    },
    onFinalize: () => {
      "worklet";
      lift.set(withSpring(1, spring("snap")));
    },
  });

  // a step crossed while dragging, and a tick as the thumb meets the floor or an end: thresholds, not a stream
  useAnimatedReaction(
    () => (dragging.get() ? Math.round(((value.get() - min) / span) * steps) : -1),
    (now, before) => {
      if (now < 0 || before === null || before < 0 || now === before) return;
      scheduleOnRN(step, value.get());
    },
  );
  useAnimatedReaction(
    () => (dragging.get() ? (value.get() <= lo.get() + span * 0.0005 ? 1 : value.get() >= max - span * 0.0005 ? 2 : 0) : -1),
    (now, before) => {
      if (now > 0 && before === 0) scheduleOnRN(tick);
    },
  );

  const thumb = useAnimatedStyle(() => {
    const run = Math.max(0, width.get() - THUMB);
    return { transform: [{ translateX: ((value.get() - min) / span) * run }, { scale: lift.get() }] };
  });
  // the filled part: a bar as long as the track, slid in from its start (only a transform moves; the track clips it)
  const fill = useAnimatedStyle(() => {
    const run = Math.max(0, width.get() - THUMB);
    return { transform: [{ translateX: ((value.get() - min) / span - 1) * run }] };
  });
  // the part of the track under the floor, where the thumb does not go
  const stopShare = (least - min) / span;

  // a press with no drag: the thumb goes there (the tap's own place along the slider, as the drag's is)
  const tap = useTapGesture({
    enabled: !disabled,
    maxDistance: 8,
    onActivate: (e) => {
      "worklet";
      const run = Math.max(1, width.get() - THUMB);
      const to = min + (Math.min(run, Math.max(0, e.x - THUMB / 2)) / run) * span;
      if (!(to >= min && to <= max)) return;
      const next = Math.min(max, Math.max(lo.get(), to));
      value.set(next);
      scheduleOnRN(release, next);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);

  const nudge = (by: number) => {
    const to = Math.min(max, Math.max(least, value.get() + by * span));
    value.set(to);
    release(to);
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    if (disabled) return;
    const by =
      e.key === "ArrowRight" || e.key === "ArrowUp"
        ? 0.05
        : e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? -0.05
          : e.key === "Home"
            ? -1
            : e.key === "End"
              ? 1
              : 0;
    if (by === 0) return;
    e.preventDefault();
    nudge(by);
  };

  const said = valueText?.(share) ?? `${share}%`;
  return (
    <GestureDetector gesture={gesture}>
      <View
        onLayout={onLayout}
        style={[styles.hit, disabled && styles.off]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: share, text: said }}
        accessibilityState={{ disabled }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === "increment" ? 0.1 : -0.1)}
        testID={testID}
        {...(WEB
          ? ({
              tabIndex: disabled ? -1 : 0,
              onKeyDown,
              "aria-valuemin": 0,
              "aria-valuemax": 100,
              "aria-valuenow": share,
              "aria-valuetext": said,
              "aria-disabled": disabled,
            } as object)
          : null)}
      >
        <View style={[styles.track, { backgroundColor: colors.border.strong }]}>
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.accent.solid }, fill]} />
          {stopShare > 0.001 ? <View style={[styles.stop, { width: `${stopShare * 100}%`, backgroundColor: colors.text.disabled }]} /> : null}
        </View>
        <Animated.View style={[styles.thumb, { boxShadow: elevation.thumb[scheme], borderColor: colors.border.subtle }, thumb]} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  hit: { height: HIT, justifyContent: "center", ...(WEB ? ({ cursor: "pointer", touchAction: "pan-y", userSelect: "none" } as object) : null) },
  off: { opacity: 0.4 },
  track: { height: TRACK, borderRadius: radius.full, marginHorizontal: THUMB / 2, overflow: "hidden" },
  stop: { position: "absolute", left: 0, top: 0, bottom: 0 },
  thumb: {
    position: "absolute",
    left: 0,
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: "#FFFFFF",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
