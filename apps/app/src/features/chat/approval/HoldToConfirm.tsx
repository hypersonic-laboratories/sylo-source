/**
 * HoldToConfirm: the yes for something that can't be taken back (a delete). Press and hold: a fill
 * sweeps the pill from its leading edge over 800 ms; let go early and it springs back; when it
 * reaches the end, `heavy`, and it's done ("commit at a distance").
 * Money is a slide (SlideToApprove); everything reversible is a tap with Undo; only this holds.
 *
 *   <HoldToConfirm label="Hold to delete" action="Delete 14 backup folders" onConfirm={approve} />
 *   <HoldToConfirm ref={hold} … />   // hold.current?.start() on a key's down, .release() on its up
 *   holdDev.hold()       // dev: a real hold, start to finish (the same path as a finger)
 *   holdDev.hold(0.6)    // dev: holds and stays at 60% (a still of the fill)
 *
 * - One number is the state: `p`, the hold's progress; the fill is its reading.
 * - The fill is a childless absolute layer, transformed only (scaleX from the leading edge), never
 *   re-laid out per frame. Release early: it springs home on `settle` (fast where it
 *   answers, slow where you decide). The label swaps to "Keep holding" while you hold.
 * - The fill is danger red (the one place red belongs: an act that can't be undone); the
 *   label keeps ≥ 4.5:1 on ink and on red in both themes (white on #C2332E 5.5, #0B0B0C on #FF6B62 7.5).
 * - Pressed things sink: PressableScale's .97 while held (press feedback stays under Reduce Motion).
 * - Reduce Motion: the fill without the sweep: the red rises in place (opacity), same 800 ms.
 * - VoiceOver / TalkBack: one button, "Hold to delete", whose activate action ("Delete 14 backup
 *   folders") confirms directly (every gesture has an accessible path).
 */

import { Trans } from "@lingui/react/macro";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { cssEase, duration, haptic, layout, type Style, spring, tween, typeScale, useReducedMotion, useTheme } from "@/design";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";

/** Dev only: hold the mounted button headlessly (features/chat/dev/requests). */
export const holdDev = { hold: (_stopAt?: number) => {} };

/** How long the yes takes to say. */
export const HOLD_MS = 800;

/** The face's padding over and under its label (Button's metrics). */
const PAD_Y = 6;

// a label swap in sequence, never two words on top of each other: the old one goes (100 ms), then
// the new one comes (150 ms after a 100 ms wait), the usual word swap without the travel
const OUT = { transitionProperty: "opacity", transitionDuration: 100, transitionTimingFunction: cssEase.out } as unknown as Style;
const IN = {
  transitionProperty: "opacity",
  transitionDuration: duration.quick,
  transitionDelay: 100,
  transitionTimingFunction: cssEase.out,
} as unknown as Style;

/** The hold, driven from outside: a key held down (Delete in the web's Library) starts it on its down and releases it on its up. */
export type HoldHandle = { start: () => void; release: () => void };

export type HoldToConfirmProps = {
  /** "Hold to delete" */
  label: string;
  /** The act, for assistive tech's direct path: "Delete 14 backup folders". */
  action: string;
  hint?: string;
  /**
   * The act. What it returns isn't read, but for `"ignored"`: the press counted for nothing (the dock's cards moved under it, ./live.ts
   * `restedAnswers`), so the fill springs home to be held again, rather than standing full on "Keep holding" with every press locked out.
   */
  onConfirm: () => unknown;
  disabled?: boolean;
  /** A taller face than the control's (a pair kept one height at large text sizes: parts' usePairHeight). */
  minHeight?: number;
  /** The same hold a finger makes, from a key: start() on its down, release() on its up. */
  ref?: Ref<HoldHandle>;
};

export function HoldToConfirm({ label, action, hint, onConfirm, disabled = false, minHeight, ref }: HoldToConfirmProps) {
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  // half a one-line face at this text size (as ui/Button's pills): a label that wraps at accessibility
  // sizes keeps the pill's round ends on a taller face, where radius.full made an oval with the words
  // pressed into its curve
  const corner = Math.max(layout.control, typeScale.headline.lineHeight * fontScale + PAD_Y * 2) / 2;
  const p = useSharedValue(0);
  const [holding, setHolding] = useState(false);
  // a sticker's celebration never covers a hold under a finger
  useHoldCelebrations("hold", holding);
  // set from handlers and timers only (never read during render)
  const done = useRef(false);

  const complete = () => {
    if (done.current) return;
    done.current = true;
    // the label stays "Keep holding" as the card becomes its receipt (no swap back on the way out)
    // the causal frame: the fill has just closed
    haptic("heavy");
    if (onConfirm() !== "ignored") return;
    done.current = false;
    setHolding(false);
    p.set(reduced ? withTiming(0, tween(duration.quick)) : withSpring(0, spring("settle")));
  };

  const start = () => {
    if (disabled || done.current) return;
    setHolding(true);
    cancelAnimation(p);
    // from wherever a quick re-press caught it: the rest of the 800 ms, linear (it's a clock)
    const left = HOLD_MS * (1 - p.get());
    p.set(
      withTiming(1, tween(left, "linear"), (finished) => {
        "worklet";
        if (finished) scheduleOnRN(complete);
      }),
    );
  };

  const release = () => {
    if (done.current) return;
    setHolding(false);
    cancelAnimation(p);
    // let go early: it springs home (RM: a 150 ms settle, no overshoot)
    p.set(reduced ? withTiming(0, tween(duration.quick)) : withSpring(0, spring("settle")));
  };

  useImperativeHandle(ref, () => ({ start, release }));

  useEffect(() => {
    if (!__DEV__) return;
    holdDev.hold = (stopAt) => {
      if (stopAt === undefined) {
        start();
        return;
      }
      // a still: held, the fill set where asked (never a timer racing the UI thread to stop it)
      setHolding(true);
      cancelAnimation(p);
      p.set(stopAt);
    };
    return () => {
      holdDev.hold = () => {};
    };
  });

  const fill = useAnimatedStyle(() =>
    reduced ? { opacity: p.get(), transform: [{ scaleX: 1 }] } : { opacity: 1, transform: [{ scaleX: Math.max(0.0001, p.get()) }] },
  );

  return (
    <PressableScale
      onPressIn={start}
      onPressOut={release}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityActions={[{ name: "activate", label: action }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "activate") complete();
      }}
      containerStyle={styles.block}
      style={[
        styles.face,
        { minHeight: Math.max(layout.control, minHeight ?? 0), borderRadius: corner, backgroundColor: colors.bg.inverse, boxShadow: elevation.pill },
      ]}
    >
      <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: corner }]} pointerEvents="none">
        <Animated.View style={[StyleSheet.absoluteFill, styles.fill, { backgroundColor: colors.status.dangerSolid }, fill]} />
      </View>
      <View style={styles.labels}>
        <Animated.View style={[holding ? OUT : IN, { opacity: holding ? 0 : 1 }]}>
          {/* as many lines as it needs, at every text size: the act it names is what you agree to (as Button), and a label that carries a page's
              title ("Hold to forget …") is longer than a phone's one line */}
          <Text variant="headline" style={{ color: colors.text.inverse }} align="center">
            {label}
          </Text>
        </Animated.View>
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.center, holding ? IN : OUT, { opacity: holding ? 1 : 0 }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text variant="headline" style={{ color: colors.text.inverse }} numberOfLines={fontScale >= 1.3 ? undefined : 1} align="center">
            <Trans>Keep holding</Trans>
          </Text>
        </Animated.View>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  block: { alignSelf: "stretch" },
  // the ink pill's metrics (Button): a min height, so the label never clips at large text sizes
  face: { paddingVertical: PAD_Y, paddingHorizontal: 24, borderCurve: "continuous", justifyContent: "center", alignItems: "center" },
  clip: { borderCurve: "continuous", overflow: "hidden" },
  fill: { transformOrigin: "left center" },
  labels: { alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  center: { alignItems: "center", justifyContent: "center" },
});
