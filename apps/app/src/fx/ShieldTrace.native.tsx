/**
 * ShieldTrace (native, Skia): the shield outline around an amount that draws itself with the slide.
 * A faint resting outline shows the shape; over it the Sylo Light ring gradient
 * traces both sides from the top centre (`end = progress`), with a soft glow under the stroke, and
 * the two halves meet at the tip at 100%: the shield closes around the money you're agreeing to.
 * When the slide returns, the stroke un-draws in sync (it is a reading of the same number).
 *
 *   <ShieldTrace width={236} height={124} progress={p}><Amount/></ShieldTrace>
 *
 * Web twin: ShieldTrace.web.tsx (SVG, same props).
 */
import { BlurMask, Canvas, Group, Path, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../design/theme";
import { type ShieldTraceProps, shieldHalves } from "./ShieldTrace.types";

const PAD = 6; // room for the glow outside the stroke

export function ShieldTrace({ width, height, progress, stroke = 2, children, style }: ShieldTraceProps) {
  const theme = useTheme();
  const paths = useMemo(() => {
    const [l, r] = shieldHalves(width, height, stroke / 2);
    return [Skia.Path.MakeFromSVGString(l), Skia.Path.MakeFromSVGString(r)] as const;
  }, [width, height, stroke]);
  const ring = theme.light.ring;
  const c = vec(width / 2, height * 0.45);
  // why −90°: the ring's blue sits at the top centre where both strokes begin
  const sweep = <SweepGradient c={c} colors={[...ring.colors]} positions={[...ring.locations]} transform={[{ rotate: -Math.PI / 2 }]} origin={c} />;

  return (
    <View style={[{ width, height }, style]}>
      <Canvas style={[styles.canvas, { width: width + PAD * 2, height: height + PAD * 2 }]} pointerEvents="none">
        <Group transform={[{ translateX: PAD }, { translateY: PAD }]}>
          {paths.map((p, i) =>
            p ? (
              <Path key={`base${i}`} path={p} style="stroke" strokeWidth={1} color={theme.colors.border.default} strokeCap="round" strokeJoin="round" />
            ) : null,
          )}
          <Group opacity={0.55}>
            {paths.map((p, i) =>
              p ? (
                <Path key={`glow${i}`} path={p} start={0} end={progress} style="stroke" strokeWidth={stroke * 2.5} strokeCap="round" strokeJoin="round">
                  {sweep}
                  <BlurMask blur={4} style="normal" />
                </Path>
              ) : null,
            )}
          </Group>
          {paths.map((p, i) =>
            p ? (
              <Path key={`line${i}`} path={p} start={0} end={progress} style="stroke" strokeWidth={stroke} strokeCap="round" strokeJoin="round">
                {sweep}
              </Path>
            ) : null,
          )}
        </Group>
      </Canvas>
      <View style={styles.content}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: { position: "absolute", left: -PAD, top: -PAD },
  content: { ...StyleSheet.absoluteFill, alignItems: "center" },
});
