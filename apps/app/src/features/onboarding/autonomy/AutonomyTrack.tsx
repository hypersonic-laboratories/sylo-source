/**
 * AutonomyTrack: the three-stop track of the autonomy dial (a segmented control).
 *
 *   <AutonomyTrack index={1} transcendent={false} onPreview={setLive} onCommit={choose} />
 *
 * - Words on every stop. Tap a word, or drag the thumb (1:1 from where it was grabbed; the offset is
 *   taken on the first move) and let go: it lands on the stop nearest the PROJECTED release,
 * carried by the hand's velocity on `settle` (ζ = 1: a serious control never
 *   bounces or jellies).
 * - Two-phase indicator: on a tap, the leading edge jumps (`snap`) and the thumb dilates to span
 *   both stops, then the trailing edge catches up (`settle`, 30 ms later). Edges are animated as
 *   left/right on an absolute, childless pill (the one layout-prop exception), so the
 *   corners hold.
 * - Haptics, one per action: `select` on each detent crossed while dragging; taps fire on press in
 *   the caller. Transcendence warns of nothing: it acts first and tells you after.
 * - `disabled`: nothing takes a press or a drag, and the track dims (no level can be changed now: not
 *   connected, or a change on its way). `empty`: no thumb at all (there is no level to show).
 * - Transcendent: the track stays the quiet sunken well with its subtle rim; only the THUMB takes
 *   the deep gradient (`deepCta.label`: the white label holds >= 4.66:1) with the CTA glow, and its
 *   stars twinkle inside it (one ambient loop, inside the one lit object). The other two labels stay
 *   text.secondary, so "selected" is carried by the lit thumb, not a faint rim. Leaving: 150 ms.
 *   The gradient fills the thumb's own rounded shape and carries its own radius and clip, so it is
 *   never a square while the thumb slides (on any platform). Arriving from another stop plays the one
 *   Flourish (./Flourish: a beam across the pill and a few stars, ~1 s), and for as long as it stays the
 *   stop chosen the pill keeps a gentle light show going (./Aurora: a sheen every 2.8 s, the hues drifting,
 *   four stars twinkling), paused in the background or under another screen. Reduce Motion: the crossfade
 *   only, and a still gradient.
 * - Labels: 14 pt (subheadline.strong's weight, a point under its size) at one size on every stop (no per-label shrink-to-fit, so the three
 *   never render at different sizes). The size is computed, not measured: it grows
 *   with Dynamic Type up to 1.3×, but never past what lets the longest word ("Transcendence") fit
 *   its stop with 10 pt of air each side, so no level's name is ever cut or crowded (375 pt phones, xLarge up).
 * - Reduce Motion: the thumb moves without travel (it is placed), labels still crossfade; a drag's
 *   release is a 150 ms `out` settle with no velocity.
 * - `still`: the stars hold still and there is no light show (a page that already has its one loop: Your Sylo's PodPulse,
 *   Settings' pod line), so the lit thumb is the only change Transcendence makes there.
 *
 * - Accessibility: a radiogroup of three radios, each checked or not and carrying its line. On the web only the stop picked is in the
 *   Tab order, and the arrows (Home, End) move the stop and the focus with it (./keys); they stop at the ends.
 *
 * Composition: View(radiogroup, measured) > GestureDetector > View(track: rim, gradient, Stars,
 *   thumb) · Row(PressableScale(label)×3)
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, useAnimatedReaction, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  angleToPoints,
  calmRelease,
  cssEase,
  duration,
  ease,
  haptic,
  material,
  ms,
  radius,
  rubberband,
  spring,
  springs,
  syloLight,
  typeScale,
  useAmbientMotion,
  useTheme,
} from "@/design";
import { Stars } from "@/fx/Stars";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { Autonomy } from "@/state/onboarding";
import { PressableScale } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { Aurora } from "./Aurora";
import { LEVEL, LEVELS } from "./copy";
import { Flourish } from "./Flourish";
import { flingStop, stopUnder, stopWidth, thumbPlace } from "./fling";
import { stopAfterKey } from "./keys";

export const TRACK_HEIGHT = 56;
/** The thumb's inset inside the track: a stop's centre is `TRACK_INSET + (i + 0.5) * (width - 2 * TRACK_INSET) / 3`. */
export const TRACK_INSET = 4;
const INSET = TRACK_INSET;
const DEEP = angleToPoints(syloLight.deepCta.angle);
/** The trailing edge's head start for the leading one: the dilation you can see. */
const TRAIL_DELAY = 30;
/** A label's own side padding inside its stop: the longest word keeps clear air to the thumb's round ends. */
const LABEL_PAD = 10;
/** The labels sit one point under subheadline (a segmented control's words, not a sentence's). */
const LABEL_SIZE = { fontSize: typeScale.subheadline.fontSize, lineHeight: 19 };
/** The labels grow with Dynamic Type up to this (the chrome cap). */
const LABEL_CAP = 1.3;
// why: "Transcendence" sets 13 glyphs at ~0.554 em in SF Pro (measured: 108 pt at 15 pt, iOS and web);
// Inter (Android) runs wider, so it gets more room
const LABEL_EM = Platform.OS === "android" ? 0.6 : 0.57;
const LONGEST = Math.max(...LEVELS.map((l) => LEVEL[l].title.length));
const LONGEST_TITLE = LEVELS.map((l) => LEVEL[l].title).reduce((a, b) => (b.length > a.length ? b : a));

let canvas: CanvasRenderingContext2D | null | undefined;
/**
 * The longest title's width at `size`, in the page's own font. The web falls back to whatever the visitor's system has (a wider sans on a
 * machine without SF or Inter), so the em estimate above can cut "Transcendence" there: the browser measures the word instead.
 */
function measuredLongest(size: number): number {
  if (Platform.OS !== "web" || typeof document === "undefined") return LONGEST * LABEL_EM * size;
  if (canvas === undefined) canvas = document.createElement("canvas").getContext("2d");
  if (canvas === null) return LONGEST * LABEL_EM * size;
  const style = typeScale["subheadline.strong"];
  canvas.font = `${style.fontWeight} ${size}px ${style.fontFamily ?? "sans-serif"}`;
  return Math.max(LONGEST * LABEL_EM * size, canvas.measureText(LONGEST_TITLE).width);
}

export type AutonomyTrackHandle = {
  /** Dev: move the thumb like a finger would, from its stop to `to`, over `ms`, then release. */
  devDrag: (to: number, durationMs: number) => void;
};

export type AutonomyTrackProps = {
  index: number;
  transcendent: boolean;
  reduced: boolean;
  /** While dragging: the stop under the thumb changed (the haptic is already fired). */
  onPreview: (index: number) => void;
  /** A stop was chosen by tap or by releasing a drag. */
  onCommit: (index: number, via: "tap" | "drag") => void;
  /** The stars don't twinkle (the page's one loop is elsewhere). */
  still?: boolean;
  /** Nothing takes a press or a drag, and the track dims. */
  disabled?: boolean;
  /** No thumb: there is no level to show. */
  empty?: boolean;
};

export const AutonomyTrack = forwardRef<AutonomyTrackHandle, AutonomyTrackProps>(function AutonomyTrack(
  { index, transcendent, reduced, onPreview, onCommit, still = false, disabled = false, empty = false },
  ref,
) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const fontScale = useFontScale();
  const id = useId();
  // web: the arrows move the stop, as a radio group's do (./keys), and the focus goes with it
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    if (disabled) return;
    const to = stopAfterKey(e.key, empty ? -1 : index);
    if (to === undefined) {
      if (e.key.startsWith("Arrow")) e.preventDefault();
      return;
    }
    e.preventDefault();
    onCommit(to, "tap");
    document.getElementById(`${id}-${LEVELS[to]}`)?.focus();
  };
  const [width, setWidth] = useState(0);
  const W = useSharedValue(0);
  const left = useSharedValue(0);
  const right = useSharedValue(0);
  const dragging = useSharedValue(0);
  const grab = useSharedValue(0);
  const calm = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    calm.set(reduced ? 1 : 0);
  }, [reduced, calm]);

  // the stop as it is now, for a layout that lands after it changed: the level can arrive between the first render and the first measure, and
  // a layout placing the thumb by the stop it was first drawn at left it on Proactive while the level read Conservative
  const stop = useRef(index);
  stop.current = index;
  const onLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (Math.abs(w - W.get()) < 0.5) return;
    W.set(w);
    const sw = (w - INSET * 2) / 3;
    // placed, not animated: nothing present at mount animates
    left.set(INSET + stop.current * sw);
    right.set(INSET + (stop.current + 1) * sw);
    setWidth(w);
  };

  // ── programmatic moves (taps, the confirmation sheet's answer): two-phase
  // an index the hand set (a detent, a release) is already where the thumb is going (./fling `thumbPlace`)
  const [place] = useState(() => thumbPlace(index));
  useEffect(() => {
    const from = place.next(index);
    if (from === undefined || dragging.get() || !W.get()) return;
    const sw = (W.get() - INSET * 2) / 3;
    const L = INSET + index * sw;
    const R = L + sw;
    if (reduced) {
      left.set(L);
      right.set(R);
      return;
    }
    const lead = springs.snap;
    const trail = springs.settle;
    if (index > from) {
      right.set(withSpring(R, lead));
      left.set(withDelay(ms(TRAIL_DELAY), withSpring(L, trail)));
    } else {
      left.set(withSpring(L, lead));
      right.set(withDelay(ms(TRAIL_DELAY), withSpring(R, trail)));
    }
  }, [index, reduced, W, left, right, dragging, place]);

  const commitDrag = (to: number) => {
    // the thumb is already landing there; the index change that follows must not re-animate it
    place.reached(to);
    onCommit(to, "drag");
  };
  const detent = (i: number) => {
    haptic("select");
    // the thumb is under the finger there, so the index change that follows must not move it either: on a fast flick the stop crossed last
    // reaches this thread after the hand has let go, and moving to it then cut the throw short, a stop before where it was heading
    place.reached(i);
    onPreview(i);
  };

  // ── drag: 1:1, offset from the first move, projected release, velocity into `settle`
  const pan = usePanGesture({
    enabled: !disabled && !empty,
    activeOffsetX: [-10, 10],
    failOffsetY: [-10, 10],
    maxPointers: 1,
    onActivate: (e) => {
      "worklet";
      cancelAnimation(left);
      cancelAnimation(right);
      const sw = (W.get() - INSET * 2) / 3;
      // keep the thumb's current width as it was caught (it may be mid-dilation)
      const centre = (left.get() + right.get()) / 2;
      left.set(centre - sw / 2);
      right.set(centre + sw / 2);
      grab.set(e.x - centre);
      dragging.set(1);
    },
    onUpdate: (e) => {
      "worklet";
      const sw = (W.get() - INSET * 2) / 3;
      const min = INSET + sw / 2;
      const max = W.get() - INSET - sw / 2;
      const raw = e.x - grab.get();
      // resistance saturates past the ends, so the thumb never hits a wall
      const over = raw < min ? raw - min : raw > max ? raw - max : 0;
      // why: 40 pt is the give a thumb this size can show before it reads as broken
      const centre = Math.min(max, Math.max(min, raw)) + (over === 0 ? 0 : rubberband(over, 40));
      left.set(centre - sw / 2);
      right.set(centre + sw / 2);
    },
    onDeactivate: (e) => {
      "worklet";
      const sw = stopWidth(W.get(), INSET);
      const centre = (left.get() + right.get()) / 2;
      // the stop the projected release points to (./fling)
      const to = flingStop(centre, e.velocityX, W.get(), INSET);
      const L = INSET + to * sw;
      // the throw: one spring at the hand's speed, critically damped and clamped (serious control);
      // Reduce Motion: a 150 ms settle, no velocity carried
      if (calm.get() === 1) {
        left.set(withTiming(L, calmRelease));
        right.set(withTiming(L + sw, calmRelease));
      } else {
        const cfg = spring("settle", { velocity: e.velocityX, overshootClamping: true });
        left.set(withSpring(L, cfg));
        right.set(withSpring(L + sw, cfg));
      }
      dragging.set(0);
      scheduleOnRN(commitDrag, to);
    },
  });

  // detents while dragging: a threshold, not a stream (one scheduleOnRN per crossing)
  useAnimatedReaction(
    () => {
      if (!dragging.get()) return -1;
      return stopUnder((left.get() + right.get()) / 2, W.get(), INSET);
    },
    (cur, before) => {
      if (cur >= 0 && before != null && before >= 0 && cur !== before) scheduleOnRN(detent, cur);
    },
  );

  useImperativeHandle(ref, () => ({
    devDrag: (to, durationMs) => {
      if (!__DEV__ || !W.get()) return;
      const sw = (W.get() - INSET * 2) / 3;
      const L = INSET + to * sw;
      dragging.set(1);
      // a finger's pace: eased like a hand, not a spring
      const cfg = { duration: ms(durationMs), easing: ease.inOut };
      left.set(withTiming(L, cfg));
      right.set(
        withTiming(L + sw, cfg, (done) => {
          "worklet";
          if (!done) return;
          dragging.set(0);
          scheduleOnRN(commitDrag, to);
        }),
      );
    },
  }));

  const thumb = useAnimatedStyle(() => ({ left: left.get(), width: Math.max(0, right.get() - left.get()) }));
  // the inverse labels ride inside the thumb: clipped to it, counter-moved so the words stay put
  const counter = useAnimatedStyle(() => ({ transform: [{ translateX: -left.get() }] }));

  const sw = width ? (width - INSET * 2) / 3 : 0;
  // the labels' one size: Dynamic Type up to the cap, and never wider than the narrowest stop allows
  const base = LABEL_SIZE;
  const fit = sw ? (sw - LABEL_PAD * 2) / measuredLongest(base.fontSize) : 1;
  const k = Math.min(fontScale, LABEL_CAP, fit);
  const size = { fontSize: base.fontSize * k, lineHeight: Math.ceil(base.lineHeight * k) };
  const deep = !empty && (transcendent || index === 2);
  // the one flourish: played when the thumb arrives at Transcendence from another stop (never at mount, nor when a level first loads)
  const [plays, setPlays] = useState(0);
  const arrived = useRef({ index, empty });
  useEffect(() => {
    const before = arrived.current;
    arrived.current = { index, empty };
    if (index === 2 && before.index !== 2 && !empty && !before.empty) setPlays((n) => n + 1);
  }, [index, empty]);
  // the light show that stays while Transcendence is the stop chosen (./Aurora); gone the moment another stop is, never under Reduce
  // Motion, and paused (phase held) in the background or under another screen
  const showing = !empty && index === 2 && !reduced;
  const ambient = useAmbientMotion(!still);
  const fill = {
    opacity: deep ? 1 : 0,
    transitionProperty: "opacity" as const,
    // why: in 250 (an Occasional-tier open), out 150 (leaving takes 150 ms)
    transitionDuration: deep ? duration.fast : duration.quick,
    transitionTimingFunction: cssEase.out,
  };

  return (
    <View
      onLayout={onLayout}
      accessibilityRole="radiogroup"
      accessibilityLabel={t`Autonomy`}
      accessibilityState={{ disabled }}
      style={disabled ? styles.disabled : undefined}
      {...(Platform.OS === "web" ? ({ onKeyDown } as object) : null)}
    >
      <GestureDetector gesture={pan}>
        <View style={[styles.track, { backgroundColor: c.bg.sunken }]}>
          {/* the track keeps its quiet rim in every state */}
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.round, { boxShadow: `inset 0 0 0 1px ${c.border.subtle}` }]} />
          <Animated.View
            pointerEvents="none"
            style={[
              styles.thumb,
              empty && styles.gone,
              // the CTA glow only while the thumb is the deep one (a switch, never an animated shadow)
              { backgroundColor: c.bg.inverse, boxShadow: deep ? `${theme.elevation.thumb}, ${theme.elevation.cta}` : theme.elevation.thumb },
              thumb,
            ]}
          />
          {/* hidden for the one frame before the track is measured, when the labels' size isn't known yet */}
          <View style={[styles.labels, !width && styles.unmeasured]}>
            {LEVELS.map((level, i) => (
              <Label
                key={level}
                nativeID={`${id}-${level}`}
                level={level}
                selected={!empty && i === index}
                // web: only the stop picked is in the Tab order (the first, with none picked); the arrows move from it
                tabStop={i === (empty ? 0 : index)}
                disabled={disabled}
                color={c.text.secondary}
                size={size}
                onPress={() => onCommit(i, "tap")}
              />
            ))}
          </View>
          {/* why: the words under the thumb are a second, inverse copy clipped to the thumb (the
              tab-colour clip technique), so a label is never half-ink-on-ink mid-travel; the clip
              is absolute and its contents are only counter-translated, so nothing reflows */}
          <Animated.View
            pointerEvents="none"
            style={[styles.clip, thumb, empty && styles.gone]}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            {/* the deep thumb: the gradient fills the thumb's own rounded shape (its own radius and clip too, so no platform ever shows
                a square corner mid-slide), fading in as it heads for Transcendence; the stars and the flourish sit at its leading end */}
            <Animated.View style={[styles.deep, fill]}>
              <LinearGradient
                colors={syloLight.deepCta.label.colors as unknown as [string, string, ...string[]]}
                locations={syloLight.deepCta.label.locations as unknown as [number, number, ...number[]]}
                start={DEEP.start}
                end={DEEP.end}
                style={[StyleSheet.absoluteFill, styles.round]}
              />
              {showing && !still ? <Aurora width={sw} height={TRACK_HEIGHT - INSET * 2} running={ambient} /> : null}
              <View style={[styles.deepEnd, { width: sw }]}>
                <Stars width={sw} height={TRACK_HEIGHT - INSET * 2} active={transcendent} moving={!still} inset={8} />
                {plays > 0 && !reduced ? <Flourish key={plays} width={sw} height={TRACK_HEIGHT - INSET * 2} /> : null}
              </View>
            </Animated.View>
            <Animated.View style={[styles.clipRow, { width }, counter]}>
              <View style={styles.labelRow}>
                {LEVELS.map((level, i) => (
                  <View key={level} style={styles.label}>
                    <LabelText level={level} color={deep ? material.text.onGradient : c.text.inverse} size={size} />
                  </View>
                ))}
              </View>
            </Animated.View>
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );
});

type LabelSize = { fontSize: number; lineHeight: number };

function Label({
  nativeID,
  level,
  selected,
  tabStop,
  disabled,
  color,
  size,
  onPress,
}: {
  nativeID: string;
  level: Autonomy;
  selected: boolean;
  tabStop: boolean;
  disabled: boolean;
  color: string;
  size: LabelSize;
  onPress: () => void;
}) {
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      nativeID={nativeID}
      accessibilityRole="radio"
      // a radio is checked (as the app's other radios say it; PressableScale writes aria-checked for the web)
      accessibilityState={{ checked: selected, disabled }}
      {...(Platform.OS === "web" ? ({ focusable: tabStop, tabIndex: tabStop ? 0 : -1 } as object) : null)}
      accessibilityLabel={`${LEVEL[level].title}. ${LEVEL[level].meaning}`}
      hitSlop={0}
      containerStyle={styles.labelHit}
      // web: the keyboard ring inside the stop, in the thumb's pill (outside it, the track's rounded
      // clip cut it to two bars)
      style={[styles.label, Platform.OS === "web" && ({ outlineOffset: -4, borderRadius: radius.full } as object)]}
    >
      <LabelText level={level} color={color} size={size} />
    </PressableScale>
  );
}

function LabelText({ level, color, size }: { level: Autonomy; color: string; size: LabelSize }) {
  return (
    <Animated.Text
      numberOfLines={1}
      // the size already carries Dynamic Type (computed above), so the system must not scale it again
      allowFontScaling={false}
      style={[
        typeScale["subheadline.strong"],
        size,
        {
          color,
          // the track's colour change crossfades 150
          transitionProperty: "color",
          transitionDuration: duration.quick,
          transitionTimingFunction: cssEase.out,
        },
      ]}
    >
      {LEVEL[level].title}
    </Animated.Text>
  );
}

const styles = StyleSheet.create({
  track: { height: TRACK_HEIGHT, borderRadius: radius.full, borderCurve: "continuous", overflow: "hidden" },
  round: { borderRadius: radius.full, borderCurve: "continuous" },
  thumb: { position: "absolute", top: INSET, bottom: INSET, borderRadius: radius.full, borderCurve: "continuous" },
  labels: { ...StyleSheet.absoluteFill, flexDirection: "row", paddingHorizontal: INSET },
  unmeasured: { opacity: 0 },
  gone: { opacity: 0 },
  disabled: { opacity: 0.5 },
  labelHit: { flex: 1 },
  label: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: LABEL_PAD },
  clip: { position: "absolute", top: INSET, bottom: INSET, borderRadius: radius.full, borderCurve: "continuous", overflow: "hidden" },
  clipRow: { position: "absolute", top: -INSET, height: TRACK_HEIGHT, start: 0 },
  labelRow: { ...StyleSheet.absoluteFill, flexDirection: "row", paddingHorizontal: INSET },
  deep: { ...StyleSheet.absoluteFill, borderRadius: radius.full, borderCurve: "continuous", overflow: "hidden" },
  deepEnd: { position: "absolute", top: 0, bottom: 0, right: 0 },
});
