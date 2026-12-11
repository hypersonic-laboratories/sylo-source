/**
 * PodCondense (web twin): the same props, in CSS. The pod is a stack of views under one
 * `filter: blur()` + opacity + scale driven by `condense`; the light core is a radial gradient.
 */
import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";
import Animated, { Easing, useAnimatedStyle } from "react-native-reanimated";

import { withAlpha } from "../design/color";
import { curves } from "../design/motion";
import { useTheme } from "../design/theme";
import { syloLight, syloLightKeys } from "../design/tokens";
import { PodRing } from "../presence/PodRing";
import type { PodCondenseProps } from "./PodCondense.types";

// Sylo Light (presence colours): sky, lilac and the deep gradient's violet.
const [SKY, LILAC] = syloLight.washColors;
const VIOLET = syloLightKeys.deepCta.display[1];

const BLUR_FROM = 24;
const SCALE_FROM = 0.96;
const outFn = Easing.bezierFn(...curves.out);

export function PodCondense({ size, stroke, win, character, canvas, poster, condense, pod, core, coreRadius, interior: room }: PodCondenseProps) {
  const theme = useTheme();
  const interior = room ?? theme.colors.pod.interior;
  const inset = (canvas - size) / 2;

  // why scale: the same gradient (closest-side, centred on the canvas) with no layout on each frame
  const coreStyle = useAnimatedStyle(() => ({ opacity: core.get(), transform: [{ scale: coreRadius.get() / (canvas / 2) }] }));
  const podStyle = useAnimatedStyle(() => {
    const k = condense.get();
    const e = outFn(k);
    return {
      opacity: Math.min(1, e * 1.4) * pod.get(),
      transform: [{ scale: SCALE_FROM + (1 - SCALE_FROM) * e }],
      filter: `blur(${(Math.pow(1 - k, 1.6) * BLUR_FROM).toFixed(2)}px)`,
    };
  });

  return (
    <View style={{ width: canvas, height: canvas }} pointerEvents="none">
      <Animated.View
        style={[
          styles.abs,
          styles.round,
          { left: 0, top: 0, width: canvas, height: canvas },
          coreStyle,
          {
            backgroundImage: `radial-gradient(closest-side, rgba(255,255,255,.95), ${withAlpha(LILAC, 0.8)} 18%, ${withAlpha(SKY, 0.42)} 45%, ${withAlpha(VIOLET, 0.16)} 72%, transparent)`,
          },
        ]}
      />
      <Animated.View style={[styles.abs, { left: inset, top: inset, width: size, height: size }, podStyle]}>
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.round,
            { boxShadow: `0 0 ${Math.round(size * 0.22)}px ${Math.round(size * 0.015)}px ${theme.light.glow.picked}` },
          ]}
        />
        <View style={StyleSheet.absoluteFill}>
          <PodRing size={size} stroke={stroke} colors={theme.light.ring.colors} positions={theme.light.ring.locations} />
        </View>
        <View
          style={[
            styles.abs,
            styles.round,
            styles.center,
            { left: (size - win) / 2, top: (size - win) / 2, width: win, height: win, backgroundColor: interior, overflow: "hidden" },
          ]}
        >
          <Image source={poster} style={{ width: character, height: character }} contentFit="cover" />
          <View
            style={[
              styles.abs,
              {
                width: character,
                height: character,
                left: (win - character) / 2,
                top: (win - character) / 2,
                backgroundImage: `radial-gradient(circle closest-side, ${withAlpha(interior, 0)} 72%, ${interior} 100%)`,
              },
            ]}
          />
          <View
            style={[
              StyleSheet.absoluteFill,
              styles.round,
              { boxShadow: `inset 0 ${win * 0.03}px ${win * 0.1}px rgba(40,24,10,${theme.isDark ? 0.28 : 0.16})` },
            ]}
          />
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  abs: { position: "absolute" },
  round: { borderRadius: 9999 },
  center: { alignItems: "center", justifyContent: "center" },
});
