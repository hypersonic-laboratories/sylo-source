/**
 * LensBench (dev only): a test backdrop under SyloNav for judging the glass (Android GLASS vs FROST,
 * web CSS). It renders INSIDE the nav target, over the tab content, so the glass samples it like any
 * page: a brand gradient, the hedgehog, hard text of three sizes and fine stripes, all placed where
 * the accessory, capsule and circle sit, because straight lines and hard edges are where
 * refraction shows (and where a bad lens shows first).
 *
 *   `?bench=1`     still (screenshots)
 *   `?bench=move`  the whole backdrop drifts up and down (the glass must stay live, frame by frame)
 *   `?bench=worst` the contrast gate's worst case: solid white under the nav in dark, solid black in
 *                  light (a white CTA in dark chat, a dark photo in light mode), for the label check
 *
 * Touch-transparent; never in release builds (the layout only mounts it under __DEV__).
 */
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";

import { p, useTheme } from "@/design";

const HEDGEHOG = require("@/assets/mascot/sylo-idle.webp");

export function LensBench({ mode }: { mode: string }) {
  const { isDark } = useTheme();
  const drift = useSharedValue(0);
  useEffect(() => {
    if (mode !== "move") return;
    drift.set(withRepeat(withTiming(1, { duration: 2400, easing: Easing.inOut(Easing.sin) }), -1, true));
    return () => cancelAnimation(drift);
  }, [mode, drift]);
  const moving = useAnimatedStyle(() => ({ transform: [{ translateY: -60 + drift.get() * 120 }] }));
  const ink = isDark ? "#F4F4F6" : "#111217";

  if (mode === "worst")
    return (
      <View pointerEvents="none" style={styles.fill}>
        <View style={[styles.worst, { backgroundColor: isDark ? "#FFFFFF" : "#000000" }]} />
      </View>
    );

  return (
    <View pointerEvents="none" style={styles.fill}>
      <Animated.View style={[styles.stage, moving]}>
        <LinearGradient colors={[p.sky, p.lilac, p.coral]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.gradient} />
        <View style={styles.stripes}>
          {Array.from({ length: 28 }, (_, k) => (
            <View key={k} style={[styles.stripe, { backgroundColor: k % 2 ? ink : "transparent" }]} />
          ))}
        </View>
        <Image source={HEDGEHOG} style={styles.hedgehog} contentFit="contain" />
        <Text style={[styles.big, { color: ink }]}>Sylo glass</Text>
        <Text style={[styles.mid, { color: ink }]}>Lines bend at the rim, never in the middle.</Text>
        <Text style={[styles.small, { color: ink }]}>The quick brown fox jumps over the lazy dog. 0123456789 The quick brown fox jumps over the lazy dog.</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { position: "absolute", top: 0, start: 0, end: 0, bottom: 0, overflow: "hidden" },
  // why bottom-anchored: the nav stack lives in the bottom ~170 dp of every phone
  worst: { position: "absolute", start: 0, end: 0, bottom: 0, height: 300 },
  stage: { position: "absolute", start: 0, end: 0, bottom: -110, height: 420 },
  gradient: { position: "absolute", start: 0, end: 0, top: 196, height: 130 },
  stripes: { position: "absolute", end: 0, width: 150, top: 230, height: 140 },
  stripe: { height: 5 },
  hedgehog: { position: "absolute", start: 4, top: 170, width: 190, height: 190 },
  big: { position: "absolute", start: 150, top: 205, fontSize: 44, fontWeight: "800", letterSpacing: -1 },
  mid: { position: "absolute", start: 16, end: 16, top: 300, fontSize: 20, fontWeight: "700" },
  small: { position: "absolute", start: 16, end: 16, top: 345, fontSize: 13, lineHeight: 16 },
});
