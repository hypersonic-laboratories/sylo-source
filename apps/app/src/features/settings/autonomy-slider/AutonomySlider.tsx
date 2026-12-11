/**
 * AutonomySlider: Settings → Autonomy's levels as a vertical slider that comes alive the further down it goes.
 *
 *   ┌───────────────────────────────────────────┐
 *   │              🐢 Conservative               │   calm: a plain raised thumb, a small shadow, nothing moves
 *   │  Asks before it starts work or changes …   │
 *   │╭─────────────────────────────────────────╮│
 *   ││              🏃 Proactive                ││   the thumb takes the half gradient (blue to violet) and a blue glow,
 *   ││  Gets on with it; sending or paying …    ││   and the track a soft wash and an accent rim
 *   │╰──────────────── ─── ────────────────────╯│
 *   │¦             ✨ Transcendence             ¦│   the deep gradient, the violet glow, the light show inside the thumb,
 *   │¦  Acts first, tells you after; only …     ¦│   and beams of light pouring down both gutters into it
 *   └───────────────────────────────────────────┘
 *
 *   <AutonomySlider view={autonomyView(state, name)} press={press} />   // ./AutonomyLevels; press(level) is true when the change was sent
 *
 * - One value drives it all: `p`, the thumb in stops (0..2, past the ends only by a rubber band), a shared value. Every layer is an animated
 *   style reading it (./slider-math `layerOpacities`), so dragging crossfades the look under the finger on the UI thread; React draws again only
 *   on a commit, a layout, or the thumb nearing Transcendence (the streams mount).
 * - Drag the thumb (it takes the touch the moment it lands, so a touch on the thumb drives the slider and a touch anywhere else scrolls the
 *   page or taps a row), or tap a row, or (web) the arrows, Home and End. A release lands where ./slider-math `stopFromRelease` says: the throw
 *   projected, never more than one stop past where the finger let go. Only a release, a tap or a key commits, through `press`; dragging through
 *   Transcendence and back sends nothing and asks nothing (the page signs the envelope, with Face ID, on Transcendence's commit only).
 * - The thumb rests on what is true: the level your Sylo holds or is being sent (view.level). A refusal, or a change from another device,
 *   moves it there.
 * - Haptics, one per action: `select` when the stop under a dragging thumb changes; a tap or key's own `select` is fired by the press.
 * - The words are centred and never move: under the thumb they are a second copy clipped to it and counter-moved (the onboarding track's
 *   technique, turned upright), dark on the plain thumb and white on the gradients, crossing in a narrow window mid-drag. The weight of the
 *   level held changes on a commit only, so nothing reflows under a finger.
 * - Rows are one pitch tall: the tallest row as measured, never under 88 pt, so the card grows with Dynamic Type and never clips. Nothing is
 *   placed until all three have measured.
 * - Reduce Motion (the device's, or Look's Reduced): a tap, key or truth change places the thumb in 150 ms; a drag still follows the finger
 *   and its release is the same 150 ms; the colours still crossfade; the streams, the light show and the arrival flourish never
 *   mount (Transcendence is a still deep gradient with its glow and wash).
 * - Accessibility: the same radiogroup of three radios the list was (checked, disabled, "Title. Line", autonomy-* testIDs); the thumb and every
 *   layer are hidden from assistive tech, so nothing is read twice. Not "adjustable": every step would commit, and a swipe past Proactive would
 *   raise Face ID mid-swipe. On the web only the level held is in the Tab order, and the ring is drawn round the thumb that covers it.
 * - `view.disabled`: no drag and no tap; the card dims unless a change is only on its way. `view.empty`: no thumb, the rows still take a tap.
 *
 * Dev (never in a store build): ?hold=<p> parks the thumb at p (0..2) as a finger would hold it, for stills; ?drag=<stop> drags it there
 * like a finger, once, after the page lands, and releases (a real commit).
 *
 * Composition: View(radiogroup) > View(card) > wash · rims · Streams · rows(PressableScale×3) · GestureDetector >
 *   Animated.View(thumb: shadows×3 · clip(fills · Aurora · Flourish · words×2) · grip · ring)
 */
import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, GestureStateManager, State, usePanGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import {
  angleToPoints,
  calmRelease,
  concentric,
  duration,
  ease,
  haptic,
  material,
  ms,
  radius,
  snapPx,
  spring,
  syloLight,
  useAmbientMotion,
  useIncreaseContrast,
  useReducedMotion,
  useTheme,
} from "@/design";
import { withAlpha } from "@/design/color";
import type { AutonomyView } from "@/features/autonomy/words";
import { Aurora } from "@/features/onboarding/autonomy/Aurora";
import { LEVEL, LEVELS } from "@/features/onboarding/autonomy/copy";
import { Flourish } from "@/features/onboarding/autonomy/Flourish";
import { stopAfterKey } from "@/features/onboarding/autonomy/keys";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { Autonomy } from "@/state/onboarding";
import { lastWordsTogether, PressableScale, Text } from "@/ui";

import { levelLine } from "../autonomy-levels";
import { Streams } from "./Streams";
import { detentOf, followP, layerOpacities, pitchOf, STOPS, stopFromRelease } from "./slider-math";

/** The thumb's inset inside the card. */
const INSET = 4;
const THUMB_RADIUS = concentric("card", INSET);
/** A row's own padding: above and below its words, and at its sides (the gutters the streams run in). */
const PAD_Y = 14;
const PAD_X = 24;
/** The thumb a press lifts to. */
const LIFT = 1.015;
/** The streams mount once the thumb is this far down (and unmount a beat after it rests above it). */
const NEAR = 1.4;
const WEB = Platform.OS === "web";
const isDev = __DEV__;

const HALF = syloLight.deepCta.half;
const DEEP = syloLight.deepCta.label;
// the gradients run at the deep CTA's 100°, as the list's checks did
const ACROSS = angleToPoints(syloLight.deepCta.angle);
const SOFT = angleToPoints(syloLight.soft.angle);
const BLUE_GLOW = { light: "0 10px 24px -12px rgba(47,126,192,.55)", dark: "0 10px 24px -12px rgba(95,168,232,.40)" };
const GRIP_ON_GRADIENT = "rgba(255,255,255,.45)";
/** How much of the wash a card on the Sylo sky keeps: a tint over the sky's glass, not a lid on it. */
const SKY_WASH = 0.35;

type Stops = readonly [string, string, ...string[]];
type Locations = readonly [number, number, ...number[]];
const stops = (g: { colors: readonly string[]; locations: readonly number[] }) => ({
  colors: g.colors as unknown as Stops,
  locations: g.locations as unknown as Locations,
});

export function AutonomySlider({ view, press }: { view: AutonomyView; press: (level: Autonomy) => boolean }) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c, isDark } = theme;
  const reduced = useReducedMotion();
  const contrast = useIncreaseContrast();
  const id = useId();
  const dev = useLocalSearchParams<{ hold?: string; drag?: string }>();

  const index = view.level === undefined ? -1 : LEVELS.indexOf(view.level);
  const empty = index < 0;
  const busy = view.busy;
  const disabled = view.disabled;

  // ── layout: the card's width, and each row's natural height (its words plus its padding); one pitch for all three
  const [width, setWidth] = useState(0);
  const [heights, setHeights] = useState<(number | undefined)[]>([]);
  const pitch = pitchOf(heights);
  const measure = (i: number) => (e: LayoutChangeEvent) => {
    const h = Math.ceil(e.nativeEvent.layout.height) + PAD_Y * 2;
    setHeights((was) => (was[i] === h ? was : Object.assign([...was], { [i]: h })));
  };
  const onCard = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    setWidth((was) => (Math.abs(was - w) < 0.5 ? was : w));
  };

  // ── the one value
  const p = useSharedValue(Math.max(0, index));
  const P = useSharedValue(pitch);
  const dragging = useSharedValue(0);
  const from = useSharedValue(0);
  const lift = useSharedValue(1);
  const calm = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    calm.set(reduced ? 1 : 0);
  }, [reduced, calm]);
  useEffect(() => {
    P.set(pitch);
  }, [pitch, P]);

  const settleTo = (to: number) => {
    p.set(reduced ? withTiming(to, calmRelease) : withSpring(to, spring("settle")));
  };

  // the thumb rests on what is true: `rest` is the stop it rests on or is heading for (null until it is first placed, which never animates). A
  // commit points it at the new stop; whatever the state says next (the change on its way, a refusal, another device's) brings it to the truth
  const rest = useRef<number | null>(null);
  useEffect(() => {
    if (!pitch || empty) {
      rest.current = null;
      return;
    }
    if (dragging.get()) return;
    if (rest.current === null) {
      rest.current = index;
      p.set(index);
    } else if (rest.current !== index) {
      rest.current = index;
      settleTo(index);
    }
    // any new word from the state (busy, a note) is a chance to come back to the truth; settleTo reads `reduced` as it is now
  }, [index, pitch, empty, view.busy, view.note, dragging, p]);

  // ── moments: on a commit only (never at mount, nor when the level first loads)
  const [plays, setPlays] = useState(0);
  const arrived = useRef(index);
  useEffect(() => {
    const before = arrived.current;
    arrived.current = index;
    if (before < 0 || index < 0 || before === index || reduced) return;
    if (index === STOPS - 1) setPlays((n) => n + 1);
  }, [index, reduced]);

  // Transcendence's light show while it is the level held, gone 150 ms after it isn't (the deep layer is fading over it by then)
  const deepHeld = index === STOPS - 1 && !reduced;
  const aurora = useLinger(deepHeld, duration.quick);
  const ambient = useAmbientMotion();

  // the streams: mounted once the thumb nears Transcendence (a threshold, one call per crossing) or while it is held
  const [near, setNear] = useState(false);
  useAnimatedReaction(
    () => p.get() > NEAR,
    (on, was) => {
      if (on !== was) scheduleOnRN(setNear, on);
    },
  );
  const streams = useLinger((near || index === STOPS - 1) && !reduced, duration.quick);

  // ── commits
  const commit = (to: number) => {
    const level = LEVELS[to];
    if (level === undefined) return;
    // the level already held: nothing to send (the thumb is already going back to it)
    if (to === index) {
      rest.current = index;
      settleTo(index);
      return;
    }
    rest.current = to;
    // not sendable now: back to what is true at once
    if (!press(level)) {
      rest.current = index;
      settleTo(index);
    }
  };
  const tick = () => haptic("select");
  const [held, setHeld] = useState(false);

  // ── drag: the thumb takes the touch as it lands, follows 1:1, gives past the ends, and lands on the projected stop
  const pan = usePanGesture({
    enabled: !disabled && !empty && pitch > 0,
    manualActivation: true,
    maxPointers: 1,
    // the touch is the slider's from the moment it lands (iOS and Android have begun the gesture by then); the web begins it only after the
    // touch-down callback, so there the first move takes it (still before any scroller could)
    onTouchesDown: (e) => {
      "worklet";
      GestureStateManager.activate(e.handlerTag);
    },
    onTouchesMove: (e) => {
      "worklet";
      if (e.state !== State.ACTIVE) GestureStateManager.activate(e.handlerTag);
    },
    onActivate: () => {
      "worklet";
      cancelAnimation(p);
      from.set(p.get());
      dragging.set(1);
      lift.set(withSpring(LIFT, spring("snap")));
      if (WEB) scheduleOnRN(setHeld, true);
    },
    onUpdate: (e) => {
      "worklet";
      p.set(followP(from.get(), e.translationY, P.get()));
    },
    onDeactivate: (e) => {
      "worklet";
      const per = P.get() > 0 ? e.velocityY / P.get() : 0;
      const to = stopFromRelease(p.get(), per);
      // one spring at the hand's speed, critically damped and clamped (a serious control never bounces); Reduce Motion: 150 ms, no velocity
      p.set(calm.get() === 1 ? withTiming(to, calmRelease) : withSpring(to, spring("settle", { velocity: per, overshootClamping: true })));
      dragging.set(0);
      scheduleOnRN(commit, to);
    },
    onFinalize: () => {
      "worklet";
      lift.set(withSpring(1, spring("snap")));
      if (WEB) scheduleOnRN(setHeld, false);
    },
  });

  // a detent tick while dragging: a threshold, not a stream
  useAnimatedReaction(
    () => (dragging.get() ? detentOf(p.get()) : -1),
    (cur, before) => {
      if (cur >= 0 && before != null && before >= 0 && cur !== before) scheduleOnRN(tick);
    },
  );

  // ── dev: park the thumb (?hold=1.5), or drag it like a finger once (?drag=2)
  const hold = isDev && dev.hold !== undefined ? Number(dev.hold) : Number.NaN;
  useEffect(() => {
    if (!isDev || !pitch || Number.isNaN(hold)) return;
    dragging.set(1);
    p.set(hold);
  }, [hold, pitch, dragging, p]);
  const dragTo = isDev && dev.drag !== undefined ? Number(dev.drag) : Number.NaN;
  const dragged = useRef(false);
  useEffect(() => {
    if (!isDev || !pitch || empty || dragged.current || !(dragTo >= 0 && dragTo < STOPS)) return;
    dragged.current = true;
    const timer = setTimeout(() => {
      dragging.set(1);
      lift.set(withSpring(LIFT, spring("snap")));
      // a finger's pace: eased like a hand, not a spring
      p.set(
        withTiming(dragTo, { duration: ms(900 * Math.max(1, Math.abs(dragTo - p.get()))), easing: ease.inOut }, (done) => {
          "worklet";
          if (!done) return;
          dragging.set(0);
          lift.set(withSpring(1, spring("snap")));
          scheduleOnRN(commit, dragTo);
        }),
      );
    }, 1200);
    return () => clearTimeout(timer);
    // once, when the page has laid out
  }, [pitch, empty, dragTo]);

  // ── web keys: the arrows move the level (each commits, as a radio group's do) and the focus goes with it
  const [ring, setRing] = useState(false);
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    if (disabled) return;
    const to = stopAfterKey(e.key, index);
    if (to === undefined) {
      if (e.key.startsWith("Arrow")) e.preventDefault();
      return;
    }
    e.preventDefault();
    commit(to);
    document.getElementById(`${id}-${LEVELS[to]}`)?.focus();
  };

  // ── styles that follow p
  const thumbStyle = useAnimatedStyle(() => ({ transform: [{ translateY: snapPx(p.get() * P.get()) }, { scale: lift.get() }] }));
  const counter = useAnimatedStyle(() => ({ transform: [{ translateY: -snapPx(p.get() * P.get()) }] }));
  const half = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).half }));
  const deep = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).deep }));
  const shadow = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).shadow }));
  const blue = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).blue }));
  const violet = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).violet }));
  const wash = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).wash }));
  const rim = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).rim }));
  const white = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).white }));
  const field = useAnimatedStyle(() => ({ opacity: layerOpacities(p.get()).field }));
  const dark = useAnimatedStyle(() => ({ opacity: 1 - layerOpacities(p.get()).white }));

  const placed = pitch > 0 && width > 0;
  const thumbW = Math.max(0, width - INSET * 2);
  const plain = isDark ? c.bg.muted : c.bg.surfaceRaised;
  const soft = isDark ? syloLight.soft.dark : syloLight.soft.light;
  // on the Sylo sky the well is the sky's own glass and the wash only tints it: the opaque wash, made for a plain page, turned the card charcoal
  // over the night sky while every other card is the sky's navy
  const sky = theme.preference === "sylo";
  const wellWash = sky ? { ...soft, colors: soft.colors.map((k) => withAlpha(k, SKY_WASH)) } : soft;

  const words = (tone: "base" | "dark" | "white") =>
    LEVELS.map((level, i) => <Words key={level} level={level} strong={i === index} tone={tone} primary={c.text.primary} secondary={c.text.secondary} />);

  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t`Autonomy`}
      accessibilityState={{ disabled }}
      style={[styles.group, disabled && !busy && styles.dim]}
      {...(WEB ? ({ onKeyDown } as object) : null)}
    >
      <View onLayout={onCard} style={[styles.card, { backgroundColor: c.bg.sunken }]}>
        {/* 1–2: the track's wash and its rims (the quiet one always, the accent one with p) */}
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, wash]}>
          <LinearGradient {...stops(wellWash)} start={SOFT.start} end={SOFT.end} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.round, { boxShadow: `inset 0 0 0 1px ${contrast ? c.border.strong : c.border.subtle}` }]}
        />
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.round, { boxShadow: `inset 0 0 0 1px ${c.accent.border}` }, rim]} />

        {/* 3: the streams, faded in with the last half stop */}
        {streams && placed ? (
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, field]}>
            <Streams width={width} pitch={pitch} />
          </Animated.View>
        ) : null}

        {/* 4: the rows, the real radios */}
        <View style={styles.rows}>
          {LEVELS.map((level, i) => {
            const tabStop = i === (empty ? 0 : index);
            return (
              <PressableScale
                key={level}
                nativeID={`${id}-${level}`}
                onPress={() => {
                  if (i !== index) commit(i);
                }}
                pressScale="pressLarge"
                disabled={disabled}
                hitSlop={0}
                // web: the ring of the level held is drawn round the thumb that covers its row
                focusRing={!(i === index && placed)}
                accessibilityRole="radio"
                accessibilityState={{ checked: i === index, disabled }}
                accessibilityLabel={`${LEVEL[level].title}. ${levelLine(level)}`}
                testID={`autonomy-${level}`}
                {...(WEB
                  ? ({
                      focusable: tabStop,
                      tabIndex: tabStop ? 0 : -1,
                      onFocus: (e: { target?: { matches?: (q: string) => boolean } }) => setRing(i === index && e.target?.matches?.(":focus-visible") === true),
                      onBlur: () => setRing(false),
                    } as object)
                  : null)}
                style={[styles.row, placed ? { height: pitch } : styles.unplaced]}
              >
                <View onLayout={measure(i)} style={styles.words}>
                  <Words level={level} strong={i === index} tone="base" primary={c.text.primary} secondary={c.text.secondary} />
                </View>
              </PressableScale>
            );
          })}
        </View>

        {/* 5–9: the thumb */}
        {placed && !empty ? (
          <GestureDetector gesture={pan}>
            <Animated.View
              style={[styles.thumb, { width: thumbW, height: pitch }, WEB && ({ cursor: held ? "grabbing" : "grab" } as object), thumbStyle]}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
              {...(WEB ? ({ "aria-hidden": true } as object) : null)}
            >
              {/* static shadows shaped like the thumb; only how much of each shows changes */}
              <Animated.View pointerEvents="none" style={[styles.fill, { backgroundColor: plain, boxShadow: theme.elevation.thumb }, shadow]} />
              <Animated.View pointerEvents="none" style={[styles.fill, { backgroundColor: plain, boxShadow: BLUE_GLOW[theme.scheme] }, blue]} />
              <Animated.View pointerEvents="none" style={[styles.fill, { backgroundColor: plain, boxShadow: theme.elevation.cta }, violet]} />
              <View pointerEvents="none" style={[styles.fill, styles.clip, { backgroundColor: plain }]}>
                <Animated.View style={[StyleSheet.absoluteFill, half]}>
                  <LinearGradient {...stops(HALF)} start={ACROSS.start} end={ACROSS.end} style={StyleSheet.absoluteFill} />
                </Animated.View>
                <Animated.View style={[StyleSheet.absoluteFill, deep]}>
                  <LinearGradient {...stops(DEEP)} start={ACROSS.start} end={ACROSS.end} style={StyleSheet.absoluteFill} />
                  {aurora ? <Aurora width={thumbW} height={pitch} running={ambient} hues={false} /> : null}
                  {plays > 0 && !reduced ? <Flourish key={plays} width={thumbW} height={pitch} /> : null}
                </Animated.View>
                {/* the words again, clipped to the thumb and counter-moved so they sit exactly over the rows' */}
                <Animated.View style={[styles.copy, { width }, counter, dark]}>
                  <Rows pitch={pitch}>{words("dark")}</Rows>
                </Animated.View>
                <Animated.View style={[styles.copy, { width }, counter, white]}>
                  <Rows pitch={pitch}>{words("white")}</Rows>
                </Animated.View>
              </View>
              <View pointerEvents="none" style={styles.gripSlot}>
                <Animated.View style={[styles.grip, { backgroundColor: c.border.default }, dark]} />
                <Animated.View style={[styles.grip, styles.gripOver, { backgroundColor: GRIP_ON_GRADIENT }, white]} />
              </View>
              {ring ? <View pointerEvents="none" style={[styles.ring, { borderColor: c.border.focus }]} /> : null}
            </Animated.View>
          </GestureDetector>
        ) : null}
      </View>
    </View>
  );
}

/** A value that turns off `after` ms later than `on` does (on at once): what fades out keeps drawing while it fades. */
function useLinger(on: boolean, after: number): boolean {
  const [shown, setShown] = useState(on);
  useEffect(() => {
    if (on) {
      setShown(true);
      return;
    }
    const timer = setTimeout(() => setShown(false), after);
    return () => clearTimeout(timer);
  }, [on, after]);
  return on || shown;
}

/** The copies' column: three rows one pitch tall, laid out as the real rows are. */
function Rows({ pitch, children }: { pitch: number; children: ReactNode }) {
  return (
    <View style={styles.rows}>
      {(Array.isArray(children) ? children : [children]).map((child, i) => (
        <View key={LEVELS[i]} style={[styles.row, { height: pitch }]}>
          <View style={styles.words}>{child}</View>
        </View>
      ))}
    </View>
  );
}

/** A level's two centred lines: its name (the level held in 600), and its one line. No emoji: the slider's colour says how far it goes. */
function Words({
  level,
  strong,
  tone,
  primary,
  secondary,
}: {
  level: Autonomy;
  strong: boolean;
  tone: "base" | "dark" | "white";
  primary: string;
  secondary: string;
}) {
  const onGradient = tone === "white" ? { color: material.text.onGradient } : undefined;
  const weight = strong ? styles.strong : styles.regular;
  return (
    <>
      <View style={styles.title}>
        <Text variant="body" style={[weight, styles.centred, { color: primary }, onGradient]}>
          {LEVEL[level].title}
        </Text>
      </View>
      <Text variant="footnote" lineBreakStrategyIOS="push-out" style={[styles.line, { color: secondary }, onGradient]}>
        {lastWordsTogether(levelLine(level))}
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  group: { marginTop: 24 },
  dim: { opacity: 0.5 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  round: { borderRadius: radius.card, borderCurve: "continuous" },
  rows: { paddingVertical: INSET },
  row: { paddingHorizontal: PAD_X, alignItems: "center", justifyContent: "center" },
  // before every row has measured: each at its own height, and nothing else placed
  unplaced: { minHeight: 88, paddingVertical: PAD_Y },
  words: { alignSelf: "stretch", alignItems: "center", gap: 2 },
  title: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", columnGap: 5 },
  centred: { textAlign: "center", flexShrink: 1 },
  line: { textAlign: "center", maxWidth: 280 },
  strong: { fontWeight: "600" },
  regular: { fontWeight: "400" },
  thumb: { position: "absolute", top: INSET, start: INSET },
  fill: { ...StyleSheet.absoluteFill, borderRadius: THUMB_RADIUS, borderCurve: "continuous" },
  clip: { overflow: "hidden" },
  copy: { position: "absolute", top: -INSET, start: -INSET },
  gripSlot: { position: "absolute", bottom: 6, start: 0, end: 0, alignItems: "center" },
  grip: { width: 24, height: 3, borderRadius: 1.5 },
  gripOver: { position: "absolute", top: 0 },
  ring: { position: "absolute", top: -INSET, bottom: -INSET, start: -INSET, end: -INSET, borderRadius: radius.card, borderWidth: 2 },
});
