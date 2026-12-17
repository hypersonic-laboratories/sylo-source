/**
 * CodeField: the "OTP roll". Six recessed wells, one hidden input.
 *
 *   <CodeField ref={input} value={code} onChangeText={setCode} status="idle" width={346} />
 *
 * - ONE hidden TextInput owns focus, paste, the keyboard and SMS autofill (`oneTimeCode` on iOS,
 *   `sms-otp` on Android, `one-time-code` on web). It lies over the wells (transparent, never opacity
 *   0, which would stop iOS hit-testing it), so a tap anywhere on the row focuses it and a long press
 *   offers Paste.
 * - Digits roll in from below the well floor on `settle` (the well clips them). Paste or autofill
 *   rolls in at the 40 ms `stagger`.
 * - One caret slides between wells on `snap` and blinks with a hard step every 1.1 s (iOS caret
 *   cadence); it restarts solid whenever it moves.
 * - status 'wrong': the row shakes [0, −5, 4, −2, 0] over 300 ms and the digits fall out downward.
 * - status 'right': each well's outline draws in mint from the bottom centre (150 ms delay + 50 ms
 *   stagger, 320 ms each, `out`); one number per well drives outline, fill and digit colour.
 * - Reduce Motion: no travel, no shake, no draw; digits and outlines crossfade (≤ 200 ms), and the
 *   meaning stays in colour + the screen's words (the calm twin).
 *
 * Composition: Animated.View(row, shake) > Well×6 (recess, focus ring, danger ring, success fill +
 *   Svg outline, digit) · mid dash · Caret (slide > blink) · TextInput (hidden owner)
 *
 * kind 'letters' (a code of a server of the person's own): eight wells as 4 + 4, a letter keyboard in
 *   capitals, and no autofill of any kind, as the phone would offer a code of digits from Sylo's own
 *   service. Every change goes to the host as typed, so a host that refuses a digit sees it.
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, forwardRef, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { cssEase, duration, ease, ms, springs } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { radius } from "../design/tokens";
import { useReducedMotion } from "../design/useReducedMotion";
import { codeDigits } from "./codeDigits";
import { type CodeKind, codeInputProps } from "./codeInput";

export type CodeStatus = "idle" | "checking" | "wrong" | "right";

export type CodeFieldProps = {
  value: string;
  onChangeText: (next: string) => void;
  /** Width available for the row; wells size from it (computed, never measured). */
  width: number;
  length?: number;
  kind?: CodeKind;
  status?: CodeStatus;
  editable?: boolean;
  /** Dev states: draw the caret and focus ring without a keyboard. */
  forceFocus?: boolean;
  onFocusChange?: (focused: boolean) => void;
  style?: ViewStyleProp;
  accessibilityLabel?: string;
};

const GAP = 8;
const MID_GAP = 22; // why: 3 + 3 reads like the code is said ("123 456"); the dash marks the pause
// why: eight letter wells, 4 + 4 as the code is shown (BCDF-GHJK), fit a 320 pt phone's tray only on tighter gaps
const LETTER_GAP = 6;
const LETTER_MID_GAP = 16;
const MAX_WELL = 56;
/** Wrong: per-digit fall (exits ~60% of the roll-in) and the stagger between wells. */
const FALL_MS = 180;
const FALL_STAGGER = 30;
/** Right: the designed beats. */
const DRAW_DELAY = 150;
const DRAW_STAGGER = 50;
const DRAW_MS = 320;

/** When the last outline closes, measured from status 'right' (hosts time the haptic + advance on it). */
export function codeRightDoneMs(length = 6): number {
  return DRAW_DELAY + DRAW_STAGGER * (length - 1) + DRAW_MS;
}
/** When the last digit has fallen out, measured from status 'wrong' (hosts clear the value then). */
export function codeWrongDoneMs(length = 6): number {
  return FALL_STAGGER * (length - 1) + FALL_MS + 40;
}

export function codeGeometry(width: number, length = 6, kind: CodeKind = "digits") {
  const letters = kind === "letters";
  const gap = letters ? LETTER_GAP : GAP;
  // the well the second group starts at, where the dash sits before it
  const split = letters ? Math.floor(length / 2) : length === 6 ? 3 : undefined;
  const mid = split === undefined ? gap : letters ? LETTER_MID_GAP : MID_GAP;
  const w = Math.min(MAX_WELL, Math.floor((width - gap * (length - 2) - mid) / length));
  const h = Math.round(w * 1.24);
  const x = (i: number) => i * (w + gap) + (split !== undefined && i >= split ? mid - gap : 0);
  const rowWidth = x(length - 1) + w;
  return { w, h, x, rowWidth, mid, split };
}

export const CodeField = forwardRef<ComponentRef<typeof TextInput>, CodeFieldProps>(function CodeField(
  { value, onChangeText, width, length = 6, kind = "digits", status = "idle", editable = true, forceFocus, onFocusChange, style, accessibilityLabel },
  ref,
) {
  const theme = useTheme();
  const { colors: c } = theme;
  const reduced = useReducedMotion();
  const [focused, setFocused] = useState(false);
  const { w, h, x, rowWidth, mid, split } = codeGeometry(width, length, kind);
  const letters = kind === "letters";

  // ── paste / autofill: stagger the roll by 40 ms from the first new digit
  // (state from the previous render, React's documented pattern; no refs read during render)
  const [track, setTrack] = useState(() => ({ value, delays: Array<number>(length).fill(0) }));
  let delays = track.delays;
  if (track.value !== value) {
    const from = commonPrefix(track.value, value);
    const burst = value.length - from > 1;
    delays = Array.from({ length }, (_, i) => (burst && i >= from ? (i - from) * duration.stagger : 0));
    setTrack({ value, delays });
  }

  // ── shake on wrong (the row, not the page)
  const shake = useSharedValue(0);
  useEffect(() => {
    if (status !== "wrong" || reduced) return;
    const seg = { duration: ms(75), easing: ease.inOut }; // why: 4 × 75 = the design’s 300 ms
    shake.set(withSequence(withTiming(-5, seg), withTiming(4, seg), withTiming(-2, seg), withTiming(0, seg)));
  }, [status, reduced, shake]);
  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shake.get() }] }));

  const active = Math.min(value.length, length - 1);
  const ringOn = (focused || !!forceFocus) && status === "idle" && editable;
  const caretOn = ringOn && value.length < length;

  return (
    <View style={[{ width: rowWidth, height: h, alignSelf: "center" }, style]}>
      <Animated.View style={[StyleSheet.absoluteFill, rowStyle]} pointerEvents="none">
        {Array.from({ length }, (_, i) => (
          <Well
            key={i}
            index={i}
            left={x(i)}
            w={w}
            h={h}
            digit={value[i] ?? ""}
            delay={delays[i]}
            status={status}
            ring={ringOn && i === active}
            reduced={reduced}
          />
        ))}
        {split !== undefined ? <View style={[styles.dash, { left: x(split) - mid / 2 - 4, top: h / 2 - 1, backgroundColor: c.border.strong }]} /> : null}
        <Caret x={x(active) + w / 2 - 1} h={h} visible={caretOn} index={active} reduced={reduced} />
      </Animated.View>

      <TextInput
        ref={ref}
        value={value}
        onChangeText={(t) => onChangeText(letters ? t : codeDigits(t, length))}
        editable={editable}
        {...codeInputProps(kind, Platform.OS)}
        caretHidden
        autoCorrect={false}
        spellCheck={false}
        keyboardAppearance={theme.isDark ? "dark" : "light"}
        selectionColor="transparent"
        accessibilityLabel={accessibilityLabel ?? (letters ? t`Verification code, ${length} letters` : t`Verification code, ${length} digits`)}
        accessibilityValue={{ text: value ? value.split("").join(" ") : t`Empty` }}
        onFocus={() => {
          setFocused(true);
          onFocusChange?.(true);
        }}
        onBlur={() => {
          setFocused(false);
          onFocusChange?.(false);
        }}
        // why: transparent text over the wells; opacity 0 would take it out of iOS hit-testing
        style={[StyleSheet.absoluteFill, styles.hidden]}
      />
    </View>
  );
});

function commonPrefix(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

// ───────────────────────────────────────────── Well

type WellProps = {
  index: number;
  left: number;
  w: number;
  h: number;
  digit: string;
  delay: number;
  status: CodeStatus;
  ring: boolean;
  reduced: boolean;
};

const AnimatedPath = Animated.createAnimatedComponent(Path);

function Well({ index, left, w, h, digit, delay, status, ring, reduced }: WellProps) {
  const theme = useTheme();
  const { colors: c, isDark } = theme;
  const r = Math.min(radius.row, w / 3.2);

  // ── the digit: one rise value and one opacity
  const rise = useSharedValue(0);
  const shown = useSharedValue(digit ? 1 : 0);
  const last = useRef(digit);
  useEffect(() => {
    const before = last.current;
    last.current = digit;
    if (digit && digit !== before) {
      cancelAnimation(rise);
      if (reduced) {
        rise.set(0);
        shown.set(withTiming(1, { duration: ms(duration.quick), easing: ease.out, reduceMotion: ReduceMotion.Never }));
        return;
      }
      // why: starts under the well floor (the well clips it), so the digit rolls up into view
      rise.set(h * 0.62);
      shown.set(0);
      rise.set(withDelay(ms(delay), withSpring(0, springs.settle)));
      shown.set(withDelay(ms(delay), withTiming(1, { duration: ms(duration.quick), easing: ease.out })));
    } else if (!digit) {
      // Backspace is typing (100+/day): no motion, it just goes
      cancelAnimation(rise);
      rise.set(0);
      shown.set(0);
    }
  }, [digit, delay, h, reduced, rise, shown]);

  // ── wrong: the digits fall out downward, staggered left to right
  useEffect(() => {
    if (status !== "wrong" || !last.current) return;
    const wait = ms(FALL_STAGGER * index);
    const cfg = { duration: ms(FALL_MS), easing: ease.out };
    if (!reduced) rise.set(withDelay(wait, withTiming(h * 0.7, cfg)));
    shown.set(withDelay(reduced ? 0 : wait, withTiming(0, { ...cfg, reduceMotion: ReduceMotion.Never })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // ── right: one number per well drives the outline, the mint fill and the digit colour
  const fused = useSharedValue(0);
  useEffect(() => {
    if (status === "right") {
      fused.set(
        reduced
          ? withTiming(1, { duration: ms(duration.crossfade), easing: ease.out, reduceMotion: ReduceMotion.Never })
          : withDelay(ms(DRAW_DELAY + DRAW_STAGGER * index), withTiming(1, { duration: ms(DRAW_MS), easing: ease.out })),
      );
    } else {
      cancelAnimation(fused);
      fused.set(0);
    }
  }, [status, index, reduced, fused]);

  const half = w - 2 * r + (h - 2 * r) + Math.PI * r; // one side, bottom centre -> top centre
  const inset = 1; // stroke 2 centred on a path 1 pt inside the edge
  const W = w - inset * 2;
  const H = h - inset * 2;
  const rr = r - inset;
  const leftPath = `M ${w / 2} ${h - inset} H ${inset + rr} A ${rr} ${rr} 0 0 1 ${inset} ${inset + H - rr} V ${inset + rr} A ${rr} ${rr} 0 0 1 ${inset + rr} ${inset} H ${w / 2}`;
  const rightPath = `M ${w / 2} ${h - inset} H ${inset + W - rr} A ${rr} ${rr} 0 0 0 ${inset + W} ${inset + H - rr} V ${inset + rr} A ${rr} ${rr} 0 0 0 ${inset + W - rr} ${inset} H ${w / 2}`;
  const outline = useAnimatedProps(() => ({
    // RM: the outline is whole and only fades (opacity on the layer below)
    strokeDashoffset: reduced ? 0 : half * (1 - fused.get()),
  }));
  const outlineLayer = useAnimatedStyle(() => ({ opacity: reduced ? fused.get() : fused.get() > 0 ? 1 : 0 }));
  const fill = useAnimatedStyle(() => ({ opacity: fused.get() }));

  // why two digits, each with its colour in its static style, and only opacity animated: an animated `color` is a text attribute, which
  // some Android builds never applied, leaving the digit the platform's default black on the dark well; opacity always lands
  const inkStyle = useAnimatedStyle(() => ({ opacity: shown.get() * (1 - fused.get()), transform: [{ translateY: rise.get() }] }));
  const mintStyle = useAnimatedStyle(() => ({ opacity: shown.get() * fused.get(), transform: [{ translateY: rise.get() }] }));
  const digitBox = { fontSize: Math.round(w * 0.6), lineHeight: h };

  return (
    <View
      style={[
        styles.well,
        {
          left,
          width: w,
          height: h,
          borderRadius: r,
          backgroundColor: c.bg.sunken,
          // why: recessed, not raised — a soft inner shadow from the top lip plus a hairline rim
          // (component exception: the design's elevation set has no "well"; values per theme)
          boxShadow: isDark
            ? "inset 0 2px 3px rgba(0,0,0,.55), inset 0 0 0 1px rgba(255,255,255,.06)"
            : "inset 0 2px 3px rgba(17,18,23,.10), inset 0 0 0 1px rgba(17,18,23,.07)",
        },
      ]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.status.successSubtle }, fill]} />
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          {
            borderRadius: r,
            borderCurve: "continuous",
            boxShadow: `inset 0 0 0 2px ${c.accent.solid}`,
            opacity: ring ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: duration.quick,
            transitionTimingFunction: cssEase.out,
          },
        ]}
      />
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          {
            borderRadius: r,
            borderCurve: "continuous",
            boxShadow: `inset 0 0 0 2px ${c.status.dangerSolid}`,
            opacity: status === "wrong" ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: status === "wrong" ? duration.micro : duration.fast,
            transitionTimingFunction: cssEase.out,
          },
        ]}
      />
      <Animated.View style={[StyleSheet.absoluteFill, outlineLayer]}>
        <Svg width={w} height={h}>
          {[leftPath, rightPath].map((d) => (
            <AnimatedPath
              key={d}
              d={d}
              stroke={c.status.successSolid}
              strokeWidth={2}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={[half, half]}
              animatedProps={outline}
            />
          ))}
        </Svg>
      </Animated.View>
      <Animated.Text allowFontScaling={false} style={[styles.digit, digitBox, { color: c.text.primary }, inkStyle]}>
        {digit}
      </Animated.Text>
      <Animated.Text
        allowFontScaling={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.digit, digitBox, { color: c.status.successText }, mintStyle]}
      >
        {digit}
      </Animated.Text>
    </View>
  );
}

// ───────────────────────────────────────────── Caret

const BLINK = {
  // why: a hard step, not a fade (iOS caret cadence): on for half the period, off for half
  "0%": { opacity: 1 },
  "49.9%": { opacity: 1 },
  "50%": { opacity: 0 },
  "100%": { opacity: 0 },
};

function Caret({ x, h, visible, index, reduced }: { x: number; h: number; visible: boolean; index: number; reduced: boolean }) {
  const { colors: c } = useTheme();
  const tx = useSharedValue(x);
  const lastIndex = useRef(index);
  useEffect(() => {
    // why: it slides one well at a time (typing, Backspace); a reset after a wrong code or a paste
    // jumps, because a caret sweeping across empty wells would read as something being erased
    const step = Math.abs(index - lastIndex.current);
    lastIndex.current = index;
    tx.set(reduced || step !== 1 || !visible ? x : withSpring(x, springs.snap));
  }, [x, index, visible, reduced, tx]);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: tx.get() }] }));
  const ch = Math.round(h * 0.42);
  return (
    <Animated.View pointerEvents="none" style={[styles.caretSlot, { top: (h - ch) / 2, height: ch, opacity: visible ? 1 : 0 }, slide]}>
      {/* keyed by well: a moved caret restarts solid, like the system caret */}
      <Animated.View
        key={`${index}-${visible}`}
        style={[
          styles.caret,
          { backgroundColor: c.accent.solid },
          visible && !reduced
            ? { animationName: BLINK, animationDuration: 1100, animationIterationCount: "infinite", animationTimingFunction: "linear", animationDelay: 500 }
            : null,
        ]}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  well: { position: "absolute", top: 0, overflow: "hidden", borderCurve: "continuous", alignItems: "center" },
  digit: {
    position: "absolute",
    left: 0,
    right: 0,
    textAlign: "center",
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    letterSpacing: 0,
  },
  dash: { position: "absolute", width: 8, height: 2, borderRadius: 1 },
  caretSlot: { position: "absolute", left: 0, width: 2 },
  caret: { flex: 1, borderRadius: 1 },
  hidden: { color: "transparent", backgroundColor: "transparent", fontSize: 1 },
});
