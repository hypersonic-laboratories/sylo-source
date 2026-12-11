/**
 * HoldToForget: the yes for taking something out of your Sylo's memory (a fact, a page's facts, everything, an import). One tap never
 * forgets: press and hold, and it's done when the fill reaches the end.
 *
 *   <HoldToForget label="Hold to forget" action="Forget this fact" onConfirm={forget} />
 *   <HoldToForget ref={hold} … />   // hold.current?.start() on a key's down, .release() on its up
 *
 * - The phases are ./hold's (tested there): press fills, let go early and it drains back, full is the act; a screen reader is asked.
 * - Holding: a solid red fill sweeps the pill from its leading edge over 1.2 s, linear (it's a clock), with a soft light on its moving edge;
 *   the words and the bin turn white where the fill has passed (a second copy of the row, clipped to the fill, so no frame shows red on
 *   red), and a red glow gathers under the pill. A light tick at each quarter while it's held; the act lands with a heavy one and the glow
 *   blooms once, then goes.
 * - Let go early: the fill drains back on `out`, quicker the less there is of it (./hold rewindMs), never a snap.
 * - A tap teaches the hold: let go before the first quarter (./hold isTap) and the words say "Keep holding" for 1.6 s (crossfading in place,
 *   ui/SwapWords, and said to a screen reader), so a press made like a button's learns what this one wants. The words stay while it's held again.
 * - Everything on the UI thread from one number, `p`: the fill, its copy and the glow are transformed or faded only, never re-laid out.
 * - Reduce Motion: no sweep and no moving light; the fill rises in place (opacity), on the same clock, and the words turn white in one
 *   short step past half.
 * - VoiceOver / TalkBack: one button, its label the hold's words; its activate action (named by `action`) asks first, in the system's
 *   own alert ("Forget this fact?" with Forget and Keep), then does the same act. The web's keyboard holds Space or Enter, as a finger.
 * - The red is the one place red belongs (an act that can't be undone). Words on it keep ≥ 4.5:1 in both themes: white on #C2332E 5.5,
 *   #0B0B0C on #FF6B62 7.5; at rest the red words sit on the danger tint, as every danger button's do.
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Alert, Platform, StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { announce } from "../core/platform/announce";
import { withAlpha } from "../design/color";
import { haptic } from "../design/haptics";
import { duration, ease, ms, tween } from "../design/motion";
import { useTheme } from "../design/theme";
import { layout } from "../design/tokens";
import { useReducedMotion } from "../design/useReducedMotion";
import { useHoldCelebrations } from "../state/celebration-holds";
import { pillRadius } from "./Button";
import { fillLeftMs, HOLD_TICKS, type HoldEvent, type HoldPhase, holdNext, isTap, rewindMs, ticksPassed } from "./hold";
import { PressableScale } from "./PressableScale";
import { SwapWords } from "./SwapWords";
import { Text } from "./Text";
import { useFontScale } from "./useFontScale";

const TRASH = { ios: "trash", android: "delete", web: "delete" } as SymbolViewProps["name"];
/** The face's padding (Button's metrics). */
const PAD_Y = 6;
const PAD_X = 24;
/** The light on the fill's moving edge (pt). */
const EDGE = 44;
/** How long "Keep holding" stays after a tap. */
const HINT_MS = 1600;
const keepHolding = () => t`Keep holding`;

/** The hold, driven from outside: a key held down starts it on its down and releases it on its up. */
export type HoldForgetHandle = { start: () => void; release: () => void };

export type HoldToForgetProps = {
  /** "Hold to forget", "Hold to forget 7 facts" */
  label: string;
  /** The act, for a screen reader's path and its question: "Forget this fact" (asked as "Forget this fact?", its first word the yes). */
  action: string;
  hint?: string;
  /**
   * The act. What it returns isn't read, but for `"ignored"`: the press counted for nothing (the list moved under it), so the fill drains
   * back to be held again, rather than standing full with every press locked out.
   */
  onConfirm: () => unknown;
  disabled?: boolean;
  /** A hold has begun (each time): time to get what the act will need ready (fx/Dissolve's `prepare`). */
  onStart?: () => void;
  /** The same hold a finger makes, from a key: start() on its down, release() on its up. */
  ref?: Ref<HoldForgetHandle>;
};

export function HoldToForget({ label, action, hint, onConfirm, disabled = false, onStart, ref }: HoldToForgetProps) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const corner = pillRadius(fontScale);
  const p = useSharedValue(0);
  const w = useSharedValue(0);
  const bloom = useSharedValue(0);
  // 0 while it's held, 1 once the act has settled: the glow gathered by the hold goes with it
  const after = useSharedValue(0);
  // 1 while a finger (or a key) is holding it: only a hold ticks its quarters (the screen reader's yes fills the pill in one short step)
  const held = useSharedValue(0);
  const [holding, setHolding] = useState(false);
  // a sticker's celebration never covers a hold under a finger
  useHoldCelebrations("hold", holding);
  // set from handlers only (never read during render)
  const phase = useRef<HoldPhase>("rest");
  // "Keep holding" in the label's place after a tap, and the timer that gives the label back
  const [teaching, setTeaching] = useState(false);
  const teachTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTeaching = () => {
    if (teachTimer.current) clearTimeout(teachTimer.current);
    teachTimer.current = null;
  };
  useEffect(() => stopTeaching, []);

  const filled = () => send("filled");

  const send = (event: HoldEvent) => {
    const next = holdNext(phase.current, event, disabled);
    phase.current = next.phase;
    switch (next.effect) {
      case "fill": {
        onStart?.();
        setHolding(true);
        // held again after a tap: the hint stays up while it's held
        stopTeaching();
        cancelAnimation(p);
        after.set(0);
        held.set(1);
        p.set(
          withTiming(1, { duration: ms(fillLeftMs(p.get())), easing: ease.linear }, (finished) => {
            "worklet";
            if (finished) scheduleOnRN(filled);
          }),
        );
        return;
      }
      case "rewind": {
        setHolding(false);
        stopTeaching();
        if (event === "release" && isTap(p.get())) {
          setTeaching(true);
          announce(keepHolding());
          teachTimer.current = setTimeout(() => setTeaching(false), HINT_MS);
        } else setTeaching(false);
        held.set(0);
        cancelAnimation(p);
        after.set(0);
        p.set(withTiming(0, reduced ? tween(duration.quick) : tween(rewindMs(p.get()))));
        return;
      }
      case "commit": {
        setHolding(false);
        stopTeaching();
        setTeaching(false);
        // before the fill closes below: the quarters it passes on the way are no hold's, so they never tick after the heavy one
        held.set(0);
        // the causal frame: the fill has just closed (or the screen reader's yes)
        haptic("heavy");
        if (p.get() < 1) p.set(withTiming(1, tween(duration.quick)));
        if (!reduced) bloom.set(withSequence(withTiming(1, tween(duration.micro)), withTiming(0, tween(duration.slow))));
        after.set(withTiming(1, tween(duration.emphasis)));
        if (onConfirm() === "ignored") send("ignored");
        return;
      }
      case "ask": {
        ask(action, (yes) => send(yes ? "confirm" : "keep"));
        return;
      }
      case "none":
        return;
    }
  };

  useImperativeHandle(ref, () => ({ start: () => send("press"), release: () => send("release") }));

  // a light tick at each quarter on the way up while it's held (none as it drains, none as the screen reader's yes fills it)
  useAnimatedReaction(
    () => p.get(),
    (now, before) => {
      if (held.get() === 1 && before !== null && ticksPassed(before, now, HOLD_TICKS) > 0) scheduleOnRN(haptic, "select");
    },
  );

  // the fill comes in from the leading edge while its copy of the row stays put: the two translations cancel
  const sweep = useAnimatedStyle(() =>
    reduced ? { opacity: p.get(), transform: [{ translateX: 0 }] } : { opacity: 1, transform: [{ translateX: (p.get() - 1) * w.get() }] },
  );
  // Reduce Motion fades the fill in place: the words swap from red to white in one short step past half (a slow crossfade of red and
  // white words over a half-red pill reads as neither); swept, the fill's own edge does the swap
  const swap = (v: number) => {
    "worklet";
    return Math.min(1, Math.max(0, (v - 0.55) * 10));
  };
  const still = useAnimatedStyle(() =>
    reduced ? { opacity: swap(p.get()), transform: [{ translateX: 0 }] } : { opacity: 1, transform: [{ translateX: (1 - p.get()) * w.get() }] },
  );
  const base = useAnimatedStyle(() => ({ opacity: reduced ? 1 - swap(p.get()) : 1 }));
  const edge = useAnimatedStyle(() => {
    const v = p.get();
    // only while it moves: in from nothing, gone as it closes
    return { opacity: reduced ? 0 : Math.min(1, v * 12) * Math.min(1, (1 - v) * 12), transform: [{ translateX: v * w.get() - EDGE }] };
  });
  const glow = useAnimatedStyle(() => ({ opacity: Math.min(1, p.get() * 0.8 * (1 - after.get()) + bloom.get() * 0.5) }));

  const words = teaching ? keepHolding() : label;
  const row = (tint: string) => (
    <View style={styles.row}>
      <SymbolView name={TRASH} size={18} weight="medium" tintColor={tint} />
      <SwapWords
        words={words}
        // both phrases hold the slot, so the bin beside them stays put when the words change
        room={[label, keepHolding()]}
        style={styles.label}
        render={(shown) => (
          <Text variant="headline" style={{ color: tint }} align="center">
            {shown}
          </Text>
        )}
      />
    </View>
  );

  return (
    <PressableScale
      onPressIn={() => send("press")}
      onPressOut={() => send("release")}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: "activate", label: action }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "activate") send("activate");
      }}
      containerStyle={styles.block}
      style={[styles.face, { borderRadius: corner, backgroundColor: colors.status.dangerSubtle }, disabled && styles.off]}
    >
      {/* under the face and inside its press, so it sinks with it (outside it, the .97 press opened a ring of page between them) */}
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { borderRadius: corner, boxShadow: `0 4px 22px 2px ${withAlpha(colors.status.dangerSolid, 0.45)}` }, glow]}
      />
      <Animated.View style={[styles.content, base]} onLayout={(e) => w.set(e.nativeEvent.layout.width)}>
        {row(colors.status.dangerText)}
      </Animated.View>
      <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: corner }]} pointerEvents="none">
        <Animated.View style={[StyleSheet.absoluteFill, styles.clip, { backgroundColor: colors.status.dangerSolid }, sweep]}>
          <Animated.View style={[StyleSheet.absoluteFill, styles.content, still]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {row(colors.text.inverse)}
          </Animated.View>
        </Animated.View>
        <Animated.View style={[styles.edge, edge]}>
          {/* a glint just inside the edge, so the edge itself stays a crisp line of red */}
          <LinearGradient
            colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.32)", "rgba(255,255,255,0)"]}
            locations={[0, 0.72, 1]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </View>
    </PressableScale>
  );
}

/** A screen reader's question, in the platform's own alert; the web (which has no such alert in React Native) asks with the browser's. */
function ask(action: string, answer: (yes: boolean) => void) {
  const question = `${action}?`;
  const yes = action.split(" ")[0] ?? action;
  if (Platform.OS === "web") {
    answer(typeof globalThis.confirm === "function" ? globalThis.confirm(question) : false);
    return;
  }
  Alert.alert(
    question,
    undefined,
    [
      { text: t`Keep`, style: "cancel", onPress: () => answer(false) },
      { text: yes, style: "destructive", onPress: () => answer(true) },
    ],
    { cancelable: true, onDismiss: () => answer(false) },
  );
}

const styles = StyleSheet.create({
  block: { alignSelf: "stretch" },
  // Button's pill: a min height, so the label never clips at large text sizes; the content box is the same for both copies of the row
  face: { minHeight: layout.control, borderCurve: "continuous", justifyContent: "center" },
  content: { paddingVertical: PAD_Y, paddingHorizontal: PAD_X, minHeight: layout.control, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  label: { flexShrink: 1 },
  clip: { borderCurve: "continuous", overflow: "hidden" },
  edge: { position: "absolute", top: 0, bottom: 0, left: 0, width: EDGE },
  off: { opacity: 0.5 },
});
