/**
 * CheckBurst: the to-do's box, and its completion celebration. Ticked while on screen, the outline fills with our accent and pops (0.85 to
 * 1.08 to 1), the check draws itself (its stroke from none of its length to all of it, in `quick` on `out`, polish #17), and ten small bits of
 * paper burst from the box and fall in about 700 ms. The title greys and is struck through beside it (TaskRow, ./StrikeTitle.tsx), and the row
 * stays where it is (./stay.ts). Un-ticking takes the fill away quietly, with no burst.
 *
 * A box that is already ticked when it appears shows as ticked at once: nothing plays when a list is drawn or a row moves to Done. Reduce
 * Motion: the box cross-fades, no pop and no bits. Every beat is a shared value on the UI thread; the JS thread only says when to start.
 *
 * Numbers: ./burst.ts.
 */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path, Rect } from "react-native-svg";

import { ease, useReducedMotion, useTheme } from "@/design";

import { type Bit, BURST, bitAt, burstBits, burstPlan, burstSeed } from "./burst";

/** The square's side, and its corner, outline and check. */
export const BOX = 18;
const STROKE = 1.5;
const RADIUS = 5;
const CHECK_AT = [
  [BOX * 0.28, BOX * 0.52],
  [BOX * 0.44, BOX * 0.68],
  [BOX * 0.74, BOX * 0.34],
] as const;
const CHECK = `M${CHECK_AT[0][0]} ${CHECK_AT[0][1]} L${CHECK_AT[1][0]} ${CHECK_AT[1][1]} L${CHECK_AT[2][0]} ${CHECK_AT[2][1]}`;
/**
 * The check's length (pt): its two strokes, measured, so the dash that draws it runs from nothing to the whole check and no further (a dash longer than
 * the path spent its first frames drawing nothing). react-native-svg has no `pathLength`, so the length is the path's own.
 */
export const CHECK_LEN =
  Math.hypot(CHECK_AT[1][0] - CHECK_AT[0][0], CHECK_AT[1][1] - CHECK_AT[0][1]) + Math.hypot(CHECK_AT[2][0] - CHECK_AT[1][0], CHECK_AT[2][1] - CHECK_AT[1][1]);

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

const NEVER = { reduceMotion: ReduceMotion.Never } as const;

export function CheckBurst({ checked, id }: { checked: boolean /** What seeds the bits (a to-do's id). */; id: string }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const plan = burstPlan(reduced);
  const fill = useSharedValue(checked ? 1 : 0);
  const check = useSharedValue(checked ? 1 : 0);
  const pop = useSharedValue(1);
  const life = useSharedValue(0);
  const was = useRef(checked);
  const plays = useRef(0);
  const [bits, setBits] = useState<Bit[] | null>(null);

  useEffect(() => {
    if (was.current === checked) return;
    was.current = checked;
    const out = { easing: Easing.out(Easing.cubic), ...NEVER };
    if (!checked) {
      // taking a tick back: the fill goes at once and quietly
      fill.set(withTiming(0, { duration: reduced ? plan.fadeMs : BURST.untickMs, ...NEVER }));
      check.set(withTiming(0, { duration: reduced ? plan.fadeMs : BURST.untickMs, ...NEVER }));
      pop.set(1);
      setBits(null);
      return;
    }
    fill.set(withTiming(1, { duration: plan.fadeMs, ...out }));
    // the check draws itself on the app's own out curve, a beat after the fill starts, so it is drawn on the colour
    check.set(withDelay(plan.pop ? BURST.checkDelayMs : 0, withTiming(1, { duration: plan.pop ? BURST.checkMs : plan.fadeMs, easing: ease.out, ...NEVER })));
    if (!plan.pop) return;
    pop.set(
      withSequence(
        withTiming(BURST.popFrom, { duration: 0, ...NEVER }),
        withTiming(BURST.popPeak, { duration: BURST.boxMs * 0.55, easing: Easing.out(Easing.quad), ...NEVER }),
        withTiming(1, { duration: BURST.boxMs * 0.45, easing: Easing.inOut(Easing.quad), ...NEVER }),
      ),
    );
    plays.current += 1;
    setBits(burstBits(burstSeed(`${id}:${plays.current}`)));
    life.set(0);
    life.set(withTiming(1, { duration: BURST.lifeMs, easing: Easing.linear, ...NEVER }));
    // the bits are gone by then: let go of them
    const gone = setTimeout(() => setBits(null), BURST.lifeMs + 50);
    return () => clearTimeout(gone);
  }, [checked, id, reduced, plan.fadeMs, plan.pop, fill, check, pop, life]);

  const boxStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.get() }] }));
  const outline = useAnimatedProps(() => ({ opacity: 1 - fill.get() }));
  const solid = useAnimatedProps(() => ({ opacity: fill.get() }));
  const stroke = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LEN * (1 - check.get()), opacity: check.get() > 0 ? 1 : 0 }));

  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.box}>
      <Animated.View style={boxStyle}>
        <Svg width={BOX} height={BOX}>
          <AnimatedRect
            animatedProps={outline}
            x={STROKE / 2}
            y={STROKE / 2}
            width={BOX - STROKE}
            height={BOX - STROKE}
            rx={RADIUS - 0.5}
            stroke={colors.border.strong}
            strokeWidth={STROKE}
            fill="none"
          />
          <AnimatedRect animatedProps={solid} x={0} y={0} width={BOX} height={BOX} rx={RADIUS} fill={colors.accent.solid} />
          <AnimatedPath
            animatedProps={stroke}
            d={CHECK}
            stroke={colors.text.inverse}
            strokeWidth={1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={`${CHECK_LEN} ${CHECK_LEN}`}
            fill="none"
          />
        </Svg>
      </Animated.View>
      {bits ? (
        <View pointerEvents="none" style={styles.origin}>
          {bits.map((bit, i) => (
            // the bits are a fixed ten in a fixed order, drawn again for each burst
            <Piece key={i} bit={bit} life={life} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Piece({ bit, life }: { bit: Bit; life: ReturnType<typeof useSharedValue<number>> }) {
  const style = useAnimatedStyle(() => {
    const at = bitAt(bit, life.get());
    return { opacity: at.alpha, transform: [{ translateX: at.x }, { translateY: at.y }, { rotate: `${at.turn}deg` }] };
  });
  return <Animated.View style={[styles.bit, { backgroundColor: bit.color }, style]} />;
}

const styles = StyleSheet.create({
  box: { width: BOX, height: BOX },
  // the burst's origin is the box's centre; the bits are drawn about it and are never touched
  origin: { position: "absolute", left: BOX / 2, top: BOX / 2, width: 0, height: 0, overflow: "visible", zIndex: 3 },
  bit: {
    position: "absolute",
    left: -BURST.bitWidth / 2,
    top: -BURST.bitHeight / 2,
    width: BURST.bitWidth,
    height: BURST.bitHeight,
    borderRadius: BURST.bitRadius,
  },
});
