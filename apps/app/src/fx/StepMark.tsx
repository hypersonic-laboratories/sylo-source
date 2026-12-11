/**
 * StepMark: the Work Ledger's 18 pt status glyph (React Bits StatusMark, re-built
 * from the idea). One glyph, morphing in place:
 *
 *   dashed ring (queued, a beat on arrival) → spinning arc (1.1 s linear) → self-drawn check (240 ms)
 *   failed → a drawn cross in danger · declined → a short dash (you said no)
 *
 *   <StepMark state="running" fresh />     // fresh = it just arrived: show the queued beat first
 *
 * SVG (react-native-svg) so the same file renders on iOS, Android and web. The spin is a Reanimated
 * CSS animation on the UI thread; the stroke draw is one shared value per mark.
 * Reduce Motion / ambient off: the arc holds still (state is still readable from its shape), the check
 * appears with a 150 ms fade instead of drawing. Decorative: the row carries the accessible state.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedProps, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";

import { cssEase, duration, ease, ms } from "../design/motion";
import { useTheme } from "../design/theme";
import { useLivingMotion, useReducedMotion } from "../design/useReducedMotion";

export type StepMarkState = "running" | "done" | "failed" | "declined";

export type StepMarkProps = {
  state: StepMarkState;
  /** The step just arrived: play the queued (dashed) beat before the arc. */
  fresh?: boolean;
  /** Run the spin (the ambient gate also applies). */
  moving?: boolean;
  size?: number;
};

const AnimatedPath = Animated.createAnimatedComponent(Path);

const SPIN = { from: { transform: [{ rotate: "0deg" }] }, to: { transform: [{ rotate: "360deg" }] } };
const OUT = { from: { opacity: 1 }, to: { opacity: 0 } };
const IN = { from: { opacity: 0 }, to: { opacity: 1 } };

const CHECK_LEN = 11; // path length of the check at 18 pt (3.5 + 7.3)
const CROSS_LEN = 16; // two 7.9 pt strokes

export function StepMark({ state, fresh = false, moving = true, size = 18 }: StepMarkProps) {
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const ambient = useLivingMotion(moving);
  const stroke = 1.5;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const k = size / 18;

  // one number drives the mark's resolution: 0 = still working, 1 = drawn
  const draw = useSharedValue(state === "running" ? 0 : 1);
  useEffect(() => {
    if (state === "running") {
      draw.set(0);
      return;
    }
    // why: 240 ms on `out` reads as a hand ticking a box, quick enough not to hold the eye
    draw.set(reduced ? 1 : withTiming(1, { duration: ms(240), easing: ease.out }));
  }, [state, reduced, draw]);

  const checkProps = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LEN * k * (1 - draw.get()) }));
  const crossProps = useAnimatedProps(() => ({ strokeDashoffset: CROSS_LEN * k * (1 - draw.get()) }));

  const resolved = state !== "running";
  // the arc lingers 150 ms after resolving and fades while the check draws (morph, don't cut)
  const [leaving, setLeaving] = useState(false);
  const was = useRef(state);
  // why: a layout effect commits `leaving` with the state change, so the arc never drops for a frame
  useLayoutEffect(() => {
    const prev = was.current;
    was.current = state;
    if (prev !== "running" || state === "running" || reduced) return;
    setLeaving(true);
    const t = setTimeout(() => setLeaving(false), duration.quick + 30);
    return () => clearTimeout(t);
  }, [state, reduced]);
  const showArc = !resolved || leaving;
  const ringColor = state === "failed" ? c.status.dangerText : c.text.tertiary;

  return (
    <View style={{ width: size, height: size }} accessible={false} importantForAccessibility="no-hide-descendants">
      {/* working: track + arc (spins) */}
      {showArc ? (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            leaving ? { animationName: OUT, animationDuration: duration.quick, animationFillMode: "both", animationTimingFunction: cssEase.out } : null,
          ]}
        >
          {fresh && !reduced && !leaving ? (
            // the queued beat: a dashed ring that hands over to the arc
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                { animationName: OUT, animationDuration: duration.quick, animationDelay: 220, animationFillMode: "both", animationTimingFunction: cssEase.out },
              ]}
            >
              <Svg width={size} height={size}>
                <Circle cx={size / 2} cy={size / 2} r={r} stroke={c.text.tertiary} strokeWidth={stroke} strokeDasharray={[circ / 16, circ / 16]} fill="none" />
              </Svg>
            </Animated.View>
          ) : null}
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              fresh && !reduced && !leaving
                ? { animationName: IN, animationDuration: duration.quick, animationDelay: 220, animationFillMode: "both", animationTimingFunction: cssEase.out }
                : null,
            ]}
          >
            <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
              <Circle cx={size / 2} cy={size / 2} r={r} stroke={c.border.default} strokeWidth={stroke} fill="none" />
            </Svg>
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                ambient
                  ? {
                      animationName: SPIN,
                      // why: 1.1 s per turn is busy without being frantic (React Bits StatusMark)
                      animationDuration: 1100,
                      animationIterationCount: "infinite",
                      animationTimingFunction: "linear",
                    }
                  : null,
              ]}
            >
              <Svg width={size} height={size}>
                <Circle
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  stroke={c.text.secondary}
                  strokeWidth={stroke}
                  strokeLinecap="round"
                  strokeDasharray={[circ * 0.28, circ]}
                  fill="none"
                  transform={`rotate(-90 ${size / 2} ${size / 2})`}
                />
              </Svg>
            </Animated.View>
          </Animated.View>
        </Animated.View>
      ) : null}

      {/* resolved: ring + drawn glyph */}
      {resolved ? (
        <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke={ringColor} strokeOpacity={state === "done" ? 0.55 : 1} strokeWidth={stroke} fill="none" />
          {state === "done" ? (
            <AnimatedPath
              d={`M${5.4 * k} ${9.3 * k} L${7.9 * k} ${11.8 * k} L${12.8 * k} ${6.4 * k}`}
              stroke={c.text.primary}
              strokeWidth={1.7}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              strokeDasharray={[CHECK_LEN * k, CHECK_LEN * k]}
              animatedProps={checkProps}
            />
          ) : state === "failed" ? (
            <AnimatedPath
              d={`M${6.2 * k} ${6.2 * k} L${11.8 * k} ${11.8 * k} M${11.8 * k} ${6.2 * k} L${6.2 * k} ${11.8 * k}`}
              stroke={c.status.dangerText}
              strokeWidth={1.7}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={[CROSS_LEN * k, CROSS_LEN * k]}
              animatedProps={crossProps}
            />
          ) : (
            <Path d={`M${6 * k} ${9 * k} L${12 * k} ${9 * k}`} stroke={c.text.tertiary} strokeWidth={1.7} strokeLinecap="round" />
          )}
        </Svg>
      ) : null}
    </View>
  );
}
