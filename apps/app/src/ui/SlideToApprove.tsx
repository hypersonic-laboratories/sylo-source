/**
 * SlideToApprove (KyKu SlideToConfirm): the one gesture that spends money.
 *
 * A tap is too easy to make by accident and a dialog is too easy to click through, so paying is a
 * slide, then a biometric check. One number drives the whole event: `x`, the thumb's
 * travel. Progress p = x / travel; the trail, the label, the shield trace (the parent's `progress`)
 * and the keyhole are all readings of it.
 *
 * - Track 60 pt, thumb 52 pt: the clay keyhole-shield, glued to where it was grabbed (the offset is
 *   taken on the first move, so it never jumps). Grabbed, it pinches (.96) and its raised lift
 *   crossfades to an inset well (clay press).
 * - The Sylo Light trail wells up behind it on `follow` (opacity .35 + .65p). The label fades
 *   (1 − 1.4p). Past the end it rubber-bands: 40·(1 − 1/(over/40 + 1)).
 * - ARMED at 92%: the keyhole turns 90° and the `arm` haptic fires once, while the finger is still
 *   down. Detected on the UI thread in an animated reaction; the haptic goes through scheduleOnRN to
 *   expo-haptics (one JS hop: Pulsar would fire in-worklet; not in this binary, noted in the README).
 * - Release: commit if x ≥ 92% or the projected end (x + project(v)) ≥ 105%; the thumb is thrown
 *   home to the end on `release` with the hand's velocity. Otherwise it returns on `release` and the
 *   trace un-draws in sync (it's the same number).
 * - Checking: the thumb plants with a spinner, "Checking it's you…" (≥ 300 ms), expo-local-
 *   authentication. No biometrics or passcode on the device: the slide is the consent.
 * - Done: one light sweep across the track (white 75%, 45% wide, 700 ms), the check draws in 280 ms
 *   after 80 ms, `success`. Failed: the track shakes 0 → 6 → −6 → 4 → 0 (80/80/60/60 ms), `error`,
 *   the thumb settles home, idle again after 1.6 s.
 * - Reduce Motion: no shake, no sweep, no pinch; the check appears; the gesture stays 1:1; releases
 *   are a 150 ms `out` settle with no overshoot and no thrown velocity.
 * - Interrupted: a touch that never becomes a drag (a tap on the thumb, a scroll that starts on it,
 *   a tap while it springs home) catches it (cancelAnimation on touch-down) and
 *   then sends it home from wherever it was, so the thumb, label and trace never freeze mid-track.
 * - A tap teaches the slide: a tap on the thumb (or on its words) that never becomes a drag nudges the
 *   thumb 28 pt along its way on a 220 ms `out` tween and settles it home, so a person who pressed it like
 *   a button sees which way it goes. The label fades a little with it (it is the same number). Reduce
 *   Motion: no travel; the thumb takes its pressed look for a moment instead.
 * - The label under the light: it keeps its own ink. Sylo Light is pale (lilac in the middle), so white on
 *   it measures 1.4–2.9:1 in the light theme while the ink holds 6:1 and more; in the dark theme the white
 *   label holds 3.8:1 or more until it has faded under half (1 − 1.4p). Planted, it is the light's own ink.
 * - Recognition: activeOffsetX ±10, failOffsetY ±10, so a diagonal scroll in the
 *   transcript stays a scroll.
 * - The trail is transform-only: a full-width window slid by `trail − width`, the gradient
 *   counter-slid inside it, so the light is revealed, never re-laid out per frame.
 * - VoiceOver: ONE button; activating it runs the same biometric path.
 * - The web's keyboard: the slide is a Tab stop (a button), and Enter or Space on it runs that same path (react-native-web never
 *   calls `onAccessibilityAction`, so without its own keys a keyboard could reach the slide and never pay).
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import * as LocalAuthentication from "expo-local-authentication";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { announce, calmRelease, duration, ease, haptic, material, ms, project, radius, spring, springs, tween, useReducedMotion, useTheme } from "@/design";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { useLanguageUpdates } from "../i18n/updates";
import { KeyholeShield } from "./KeyholeShield";
import { activates, type KeyEvent, keepKeyFromEnclosing } from "./linkKeys";
import { Text } from "./Text";
import { useBiometryName } from "./useBiometryName";

export const SLIDE_TRACK = 60;
const THUMB = 52;
const INSET = (SLIDE_TRACK - THUMB) / 2;
const ARM = 0.92;
const COMMIT_PROJECTED = 1.05;
const MIN_CHECK = 300; // ms: a check that flashes by reads as skipped
/** A tap's nudge: how far the thumb shows its way (pt), and how long it takes to get there. */
const NUDGE = 28;
const NUDGE_MS = 220;
/** A touch that ends within this much of where it began, this soon, is a tap (a scroll that starts on the thumb moves further). */
const TAP_SLOP = 10;
const TAP_MS = 500;

export type SlidePhase = "idle" | "dragging" | "checking" | "done" | "failed";

export type SlideToApproveProps = {
  /** "Slide to pay $620" */
  label: string;
  /** Shared progress 0..1 for readings outside the control (the shield trace). */
  progress?: SharedValue<number>;
  /** The prompt the system biometric sheet shows. */
  reason: string;
  /** Called after the done beat has played (the parent morphs into its receipt). */
  onApproved: () => void;
  onPhase?: (phase: SlidePhase) => void;
  disabled?: boolean;
};

/** Dev only: lets a headless autoplay script drag the thumb (the real path, motion and haptics included). */
export const slideDev = { run: (_kind: "success" | "fail" | "short") => {} };

export function SlideToApprove({ label, progress: outer, reason, onApproved, onPhase, disabled = false }: SlideToApproveProps) {
  useLanguageUpdates();
  const { colors, light, elevation, isDark } = useTheme();
  const reduced = useReducedMotion();
  const [phase, setPhaseState] = useState<SlidePhase>("idle");
  // a sticker's celebration never covers a slide under a finger, or its check
  useHoldCelebrations("slide", phase === "dragging" || phase === "checking");
  const phaseRef = useRef<SlidePhase>("idle");
  // the track's width lives on the UI thread with everything drawn from it: as React state, a fresh
  // slide showed the whole trail at 35% for a frame (its width landed a frame before the style that
  // hides most of it)
  const trackW = useSharedValue(0);
  const mock = useRef<boolean | null>(null);
  const alive = useRef(true);
  const biometry = useBiometryName();

  const setPhase = (p: SlidePhase) => {
    phaseRef.current = p;
    setPhaseState(p);
    onPhase?.(p);
  };

  // ── one number: x (pt of travel)
  const x = useSharedValue(0);
  const travel = useSharedValue(1);
  const inner = useSharedValue(0);
  const progress = outer ?? inner;
  const dragging = useSharedValue(0);
  const armed = useSharedValue(0);
  const turn = useSharedValue(0);
  const grab = useSharedValue(0);
  const activated = useSharedValue(0); // 1 once this touch became a drag
  const calm = useSharedValue(reduced ? 1 : 0); // Reduce Motion, readable from the release worklet
  const start = useSharedValue(0);
  const trail = useSharedValue(0);
  const status = useSharedValue(0); // 1 while a status line replaces the label
  const shake = useSharedValue(0);
  const sweep = useSharedValue(-1);
  const check = useSharedValue(0);
  // where and when this touch began, to tell a tap from a scroll that started on the thumb
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  const downAt = useSharedValue(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    calm.set(reduced ? 1 : 0);
  }, [reduced, calm]);
  // the status line takes over the label's place on the commit that shows its words: written from
  // confirm() on the JS tick, the UI thread raised the old label ("Slide to pay $620", white on the
  // light) for a frame before "Checking it's you…" had rendered
  useLayoutEffect(() => {
    if (phase === "checking" || phase === "done" || phase === "failed") status.set(1);
    else if (phase === "idle") status.set(0);
  }, [phase, status]);

  // progress, the trail and the arm all read x on the UI thread
  useAnimatedReaction(
    () => Math.min(1, Math.max(0, x.get() / travel.get())),
    (p) => progress.set(p),
  );
  useAnimatedReaction(
    () => x.get(),
    // why `follow`: the light wells up just behind the thumb, a beat late, like something filling
    (v) => trail.set(withSpring(v, springs.follow)),
  );
  useAnimatedReaction(
    () => (dragging.get() === 1 && x.get() >= travel.get() * ARM ? 1 : 0),
    (now, before) => {
      if (before === null || now === before || dragging.get() !== 1) return;
      armed.set(now);
      turn.set(withSpring(now, springs.snap));
      // the key turn: once, before the finger lifts, on the frame the slide arms
      if (now === 1) scheduleOnRN(haptic, "arm");
    },
  );

  const confirm = async () => {
    const p = phaseRef.current;
    if (p === "checking" || p === "done" || disabled) return;
    setPhase("checking");
    announce(checking());
    // the accessible path starts with the thumb home: carry it to the end so the state reads the same.
    // A thrown thumb is already on its way (release, clamped): leave that spring alone, or `settle`
    // would inherit its velocity unclamped and carry it past the end of the track
    if (x.get() < travel.get() * 0.5)
      x.set(reduced ? withTiming(travel.get(), calmRelease) : withSpring(travel.get(), spring("settle", { overshootClamping: true })));
    armed.set(1);
    turn.set(withSpring(1, springs.snap));
    const t0 = Date.now();
    let ok = false;
    try {
      ok = await authenticate(reason, mock.current);
    } catch {
      ok = false;
    }
    const wait = MIN_CHECK - (Date.now() - t0);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (!alive.current) return;
    if (ok) {
      setPhase("done");
      announce(t`Approved`);
      haptic("success");
      if (!reduced) sweep.set(withTiming(1, { duration: ms(700), easing: ease.sylo }));
      check.set(reduced ? 1 : withDelay(ms(80), withTiming(1, { duration: ms(280), easing: ease.out })));
      // why 650 ms: the sweep has crossed and the check is drawn before the card becomes its receipt
      setTimeout(() => alive.current && onApproved(), ms(650));
    } else {
      setPhase("failed");
      announce(failed(), { assertive: true });
      haptic("error");
      if (!reduced) {
        shake.set(
          withSequence(
            withTiming(6, { duration: ms(duration.micro), easing: ease.linear }),
            withTiming(-6, { duration: ms(duration.micro), easing: ease.linear }),
            withTiming(4, { duration: ms(60), easing: ease.linear }),
            withTiming(0, { duration: ms(60), easing: ease.linear }),
          ),
        );
      }
      x.set(reduced ? withTiming(0, calmRelease) : withSpring(0, spring("settle")));
      armed.set(0);
      turn.set(withSpring(0, springs.snap));
      setTimeout(() => {
        if (!alive.current || phaseRef.current !== "failed") return;
        setPhase("idle");
      }, 1600);
    }
  };

  // (defined before `release`: a worklet captures what exists when it is created)
  /** Back to the start (a short slide, or a touch that never became a drag). */
  const goHome = (vx: number) => {
    "worklet";
    armed.set(0);
    turn.set(withSpring(0, springs.snap));
    x.set(calm.get() === 1 ? withTiming(0, calmRelease) : withSpring(0, spring("release", { velocity: vx, overshootClamping: true })));
  };

  /** The hand lets go (or the script does): throw to the end and check, or go home. */
  const release = (vx: number) => {
    "worklet";
    dragging.set(0);
    const rm = calm.get() === 1;
    const t = travel.get();
    const at = x.get();
    const commit = at >= t * ARM || at + project(vx) >= t * COMMIT_PROJECTED;
    if (commit) {
      if (armed.get() === 0) {
        armed.set(1);
        turn.set(withSpring(1, springs.snap));
        scheduleOnRN(haptic, "arm");
      }
      x.set(rm ? withTiming(t, calmRelease) : withSpring(t, spring("release", { velocity: vx, overshootClamping: true })));
      scheduleOnRN(confirm);
    } else {
      goHome(vx);
      scheduleOnRN(setPhase, "idle");
    }
  };

  /** A tap with no drag: show the way (from home only; a thumb on its way home just goes home). */
  const nudge = () => {
    "worklet";
    if (dragging.get() === 1 || x.get() > 0.5) return;
    if (calm.get() === 1) {
      grab.set(withSequence(withTiming(1, tween(duration.quick)), withTiming(0, tween(duration.fast))));
      return;
    }
    x.set(withSequence(withTiming(NUDGE, tween(NUDGE_MS)), withSpring(0, spring("settle", { overshootClamping: true }))));
  };

  const follow = (tx: number) => {
    "worklet";
    const t = travel.get();
    const raw = start.get() + tx;
    // resistance saturates past the end (KyKu): the further you push, the less it follows
    x.set(raw < 0 ? 0 : raw > t ? t + 40 * (1 - 1 / ((raw - t) / 40 + 1)) : raw);
  };

  const canDrag = phase === "idle" || phase === "dragging" || phase === "failed";
  const pan = usePanGesture({
    enabled: canDrag && !disabled,
    activeOffsetX: [-10, 10],
    failOffsetY: [-10, 10],
    maxPointers: 1,
    hitSlop: 10,
    onBegin: (e) => {
      "worklet";
      // catch it mid-flight: the presentation value is where the finger meets it
      cancelAnimation(x);
      activated.set(0);
      downX.set(e.absoluteX);
      downY.set(e.absoluteY);
      downAt.set(Date.now());
      grab.set(withTiming(1, { duration: ms(duration.pressIn), easing: ease.out }));
    },
    onActivate: (e) => {
      "worklet";
      // the grab offset is taken on the first move: the thumb stays glued to the finger, no jump
      start.set(x.get() - e.translationX);
      activated.set(1);
      dragging.set(1);
      status.set(0);
      scheduleOnRN(setPhase, "dragging");
    },
    onUpdate: (e) => {
      "worklet";
      follow(e.translationX);
    },
    onDeactivate: (e) => {
      "worklet";
      release(e.velocityX);
    },
    onFinalize: (e) => {
      "worklet";
      grab.set(withSpring(0, springs.snap));
      // a touch that never became a drag stopped the thumb where it was: let it finish its trip home
      if (activated.get() === 0 && x.get() > 0.5) goHome(0);
      // a tap on the thumb at home: it was pressed like a button, so show the way
      else if (
        activated.get() === 0 &&
        Math.abs(e.absoluteX - downX.get()) < TAP_SLOP &&
        Math.abs(e.absoluteY - downY.get()) < TAP_SLOP &&
        Date.now() - downAt.get() < TAP_MS
      )
        nudge();
      activated.set(0);
    },
  });
  // a tap on the slide's words (anywhere but the thumb) teaches the same way; a scroll that starts there stays a scroll
  const tap = useTapGesture({
    enabled: canDrag && !disabled,
    maxDistance: TAP_SLOP,
    maxDuration: TAP_MS,
    onActivate: () => {
      "worklet";
      nudge();
    },
  });

  // ── dev: a scripted drag through the same worklets (headless verification)
  useEffect(() => {
    if (!__DEV__) return;
    slideDev.run = (kind) => {
      mock.current = kind !== "fail";
      const t = travel.get();
      setPhase("dragging");
      grab.set(withTiming(1, { duration: ms(duration.pressIn), easing: ease.out }));
      dragging.set(1);
      const end = kind === "short" ? t * 0.58 : t + 18; // past the end: shows the rubber band
      const target = end > t ? t + 40 * (1 - 1 / ((end - t) / 40 + 1)) : end;
      x.set(
        withSequence(
          withTiming(t * 0.3, { duration: ms(360), easing: ease.inOut }),
          withTiming(target, { duration: ms(kind === "short" ? 380 : 620), easing: ease.out }),
        ),
      );
      setTimeout(
        () => {
          grab.set(withSpring(0, springs.snap));
          // the real release worklet, on the UI thread, with a gentle hand's velocity
          scheduleOnUI(release, kind === "short" ? 120 : 260);
        },
        ms(360 + (kind === "short" ? 380 : 620) + 260),
      );
    };
    return () => {
      slideDev.run = () => {};
    };
  });

  // ── readings
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() }, { scale: reduced ? 1 : 1 - 0.04 * grab.get() }],
  }));
  const wellStyle = useAnimatedStyle(() => ({ opacity: grab.get() }));
  // the trail window is the full track wide; it slides in from the left by (reach − width) and the
  // gradient slides the other way inside it, so the light stays put and is revealed (transform only)
  const trailStyle = useAnimatedStyle(() => {
    const p = Math.min(1, Math.max(0, trail.get() / travel.get()));
    const reach = Math.max(0, trail.get()) + THUMB + INSET * 2;
    return { opacity: 0.35 + 0.65 * p, transform: [{ translateX: Math.min(0, reach - trackW.get()) }] };
  });
  const trailFillStyle = useAnimatedStyle(() => {
    const reach = Math.max(0, trail.get()) + THUMB + INSET * 2;
    return { transform: [{ translateX: -Math.min(0, reach - trackW.get()) }] };
  });
  // widths in styles of their own: they change only on layout, never on the gesture's frames
  const fullWidth = useAnimatedStyle(() => ({ width: trackW.get() }));
  const sweepWidth = useAnimatedStyle(() => ({ width: trackW.get() * 0.45 }));
  const labelStyle = useAnimatedStyle(() => ({
    opacity: status.get() === 1 ? 1 : Math.max(0, 1 - 1.4 * progress.get()),
  }));
  const shakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shake.get() }] }));
  const sweepStyle = useAnimatedStyle(() => ({
    opacity: sweep.get() > -1 && sweep.get() < 1 ? 1 : 0,
    transform: [{ translateX: (-0.45 + 1.45 * Math.max(0, sweep.get())) * trackW.get() }],
  }));
  const keyStyle = useAnimatedStyle(() => ({ opacity: 1 - check.get() }));

  const statusText = phase === "checking" ? checking() : phase === "done" ? t`Approved` : phase === "failed" ? failed() : label;
  const planted = phase === "checking" || phase === "done";
  const ink = colors.text.primary;

  return (
    <Animated.View
      style={[styles.wrap, shakeStyle]}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t`Checks it’s you with ${biometry}, then pays.`}
      aria-busy={phase === "checking"}
      aria-disabled={disabled || phase === "done"}
      accessibilityValue={phase === "idle" || phase === "dragging" ? undefined : { text: statusText }}
      accessibilityActions={[{ name: "activate", label }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "activate") void confirm();
      }}
      // the web's keyboard: Enter or Space on the slide itself (never held down, never with a modifier) asks the same as VoiceOver's activate
      {...(Platform.OS === "web"
        ? ({
            onKeyDown: (e: KeyEvent) => {
              keepKeyFromEnclosing(e);
              if (!activates(e, "button")) return;
              e.preventDefault?.();
              void confirm();
            },
          } as object)
        : null)}
    >
      <View
        style={[
          styles.track,
          { backgroundColor: colors.bg.sunken, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}, inset 0 2px 6px rgba(0,0,0,${isDark ? 0.35 : 0.06})` },
        ]}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          trackW.set(w);
          travel.set(Math.max(1, w - THUMB - INSET * 2));
        }}
      >
        <Animated.View style={[styles.trail, fullWidth, trailStyle]} pointerEvents="none">
          <AnimatedGradient
            colors={light.signature.colors as unknown as [string, string, ...string[]]}
            locations={light.signature.locations as unknown as [number, number, ...number[]]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            // why track-wide: the trail REVEALS the light rather than squeezing the whole gradient into
            // a short pill (which mixes blue and coral into mud at low progress)
            style={[styles.trailFill, fullWidth, trailFillStyle]}
          />
        </Animated.View>
        {!reduced ? (
          <Animated.View style={[styles.sweep, sweepWidth, sweepStyle]} pointerEvents="none">
            <LinearGradient
              colors={material.overlay.sweep as unknown as [string, string, ...string[]]}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        ) : null}
      </View>

      {/* the label is in flow: at accessibility sizes it wraps to two lines and the track grows with it */}
      <GestureDetector gesture={tap}>
        <Animated.View style={[styles.labelBox, planted ? styles.labelPlanted : styles.labelHome, labelStyle]}>
          {/* why capped at 1.3× (the design's chrome cap): the track and thumb are a fixed control; unclamped,
            an AX5 label filled two lines and still cut the amount you agree to ("Slide to pay $6…") */}
          <Text
            variant="headline"
            align="center"
            numberOfLines={2}
            maxFontSizeMultiplier={1.3}
            style={{ color: phase === "failed" ? colors.status.dangerText : planted ? material.text.onLight : ink }}
          >
            {phase === "failed" ? failedShort() : statusText}
          </Text>
        </Animated.View>
      </GestureDetector>

      <View style={styles.thumbLane} pointerEvents="box-none">
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.thumb, { boxShadow: `${elevation.thumb}, ${material.clay.lift}` }, thumbStyle]}>
            {/* clay press: the raised lift crossfades to an inset well while held */}
            <Animated.View style={[StyleSheet.absoluteFill, styles.round, styles.well, wellStyle]} pointerEvents="none" />
            {phase === "checking" ? (
              <ActivityIndicator color={material.clay.ink} />
            ) : (
              <>
                <Animated.View style={keyStyle}>
                  <KeyholeShield size={32} turn={turn} />
                </Animated.View>
                {phase === "done" ? <DrawnCheck draw={check} /> : null}
              </>
            )}
          </Animated.View>
        </GestureDetector>
      </View>
    </Animated.View>
  );
}

const checking = () => t`Checking it’s you…`;
const failed = () => t`Couldn’t confirm it’s you. Try again.`;
// on the track: one line beside the thumb (the full sentence left "again." alone on a second line);
// the slide coming home and its label returning after 1.6 s say "try again" there, and VoiceOver
// still hears the whole sentence (announce + value)
const failedShort = () => t`Couldn’t confirm it’s you`;
// (planted labels use material.text.onLight: on the full Sylo Light trail, near-black holds >= 6:1
// along the whole gradient; white falls under 2:1 on the lilac)
const AnimatedGradient = Animated.createAnimatedComponent(LinearGradient);

const AnimatedPath = Animated.createAnimatedComponent(Path);
const CHECK = "M2 9.5 L7.4 14.6 L18 3.6";
const CHECK_LEN = 23;

/** A check that draws itself (KyKu DrawnCheck), a beat after the thumb lands. */
function DrawnCheck({ draw }: { draw: SharedValue<number> }) {
  const props = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LEN * (1 - draw.get()) }));
  return (
    <View style={styles.check} pointerEvents="none">
      <Svg width={20} height={18} viewBox="0 0 20 18">
        <AnimatedPath
          d={CHECK}
          stroke={material.clay.ink}
          strokeWidth={2.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          strokeDasharray={`${CHECK_LEN} ${CHECK_LEN}`}
          animatedProps={props}
        />
      </Svg>
    </View>
  );
}

/** Biometric check. No security set up at all: the slide itself is the consent (KyKu). */
async function authenticate(reason: string, mocked: boolean | null): Promise<boolean> {
  if (__DEV__ && mocked !== null) {
    // headless autoplay: the simulator's sheet can't be answered by a script
    await new Promise((r) => setTimeout(r, 650));
    return mocked;
  }
  if (Platform.OS === "web") return true; // web: the passkey step-up is a stub for now
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  if (level === LocalAuthentication.SecurityLevel.NONE) return true;
  const res = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: t`Not now` });
  return res.success;
}

const styles = StyleSheet.create({
  // minHeight, never height: the label may wrap at accessibility sizes
  wrap: { minHeight: SLIDE_TRACK, alignSelf: "stretch", justifyContent: "center" },
  track: { ...StyleSheet.absoluteFill, borderRadius: radius.full, borderCurve: "continuous", overflow: "hidden" },
  trail: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: radius.full, borderCurve: "continuous", overflow: "hidden" },
  labelBox: { minHeight: SLIDE_TRACK, paddingVertical: 8, alignItems: "center", justifyContent: "center" },
  thumbLane: { ...StyleSheet.absoluteFill, justifyContent: "center" },
  labelHome: { paddingStart: THUMB + INSET * 2, paddingEnd: 16 },
  labelPlanted: { paddingStart: 16, paddingEnd: THUMB + INSET * 2 },
  sweep: { position: "absolute", top: 0, bottom: 0, left: 0 },
  trailFill: { position: "absolute", top: 0, bottom: 0, left: 0 },
  thumb: {
    marginStart: INSET,
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: material.clay.white, // clay, the same in both themes
    alignItems: "center",
    justifyContent: "center",
  },
  round: { borderRadius: THUMB / 2 },
  well: { boxShadow: material.clay.press, backgroundColor: material.clay.well },
  check: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
