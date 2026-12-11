/**
 * ShieldTrace (web twin): the same crest in SVG. Each half has pathLength 1, so the trace is
 * `strokeDashoffset = 1 − progress` driven from the same shared value. A linear gradient stands in
 * for the native sweep (SVG has no conic gradient). No CanvasKit on web.
 */
import { useId } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedProps } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { useTheme } from "../design/theme";
import { type ShieldTraceProps, shieldHalves } from "./ShieldTrace.types";

const AnimatedPath = Animated.createAnimatedComponent(Path);

export function ShieldTrace({ width, height, progress, stroke = 2, children, style }: ShieldTraceProps) {
  const theme = useTheme();
  // one document on the web: each shield needs its own gradient id
  const id = `sylo-shield-${useId().replace(/:/g, "")}`;
  const [l, r] = shieldHalves(width, height, stroke / 2);
  const ring = theme.light.ring;
  const trace = useAnimatedProps(() => ({ strokeDashoffset: 1 - Math.min(1, Math.max(0, progress.get())) }));
  return (
    <View style={[{ width, height }, style]}>
      <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            {ring.colors.map((c, i) => (
              <Stop key={i} offset={ring.locations[i]} stopColor={c} />
            ))}
          </LinearGradient>
        </Defs>
        {[l, r].map((d, i) => (
          <Path key={`b${i}`} d={d} stroke={theme.colors.border.default} strokeWidth={1} fill="none" strokeLinecap="round" />
        ))}
        {[l, r].map((d, i) => (
          <AnimatedPath
            key={`t${i}`}
            d={d}
            {...({ pathLength: 1 } as object)}
            strokeDasharray="1 1"
            animatedProps={trace}
            stroke={`url(#${id})`}
            strokeWidth={stroke}
            fill="none"
            strokeLinecap="round"
          />
        ))}
      </Svg>
      <View style={styles.content}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { ...StyleSheet.absoluteFill, alignItems: "center" },
});
