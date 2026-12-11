/**
 * The bar over the thread while the phone can't reach its Sylo (./connection-bar.ts): one calm line under the header, "Offline. Messages send when you’re back." or "Can’t reach your Sylo. Trying again." It shows after a moment of being away, never for a blip, and clears itself
 * the moment the link is back. Never a gate: the thread stays readable and the composer works; each message says what became of it under it.
 * A polite live region, so a screen reader hears it once. A pill of the raised surface, not glass and not a band, so the header's fade is
 * untouched. Reduce Motion: it cuts in and out.
 */
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";

import { duration, radius, useReducedMotion, useTheme } from "@/design";
import { Text } from "@/ui";

import { BAR_AFTER_MS, type BarWords, barWordsFor } from "./connection-bar";
import { useChat } from "./store";

const GLYPHS = {
  offline: { ios: "wifi.slash", android: "wifi_off", web: "wifi_off" },
  unreachable: { ios: "icloud.slash", android: "cloud_off", web: "cloud_off" },
} as const;

export function ConnectionBar({ top }: { top: number }) {
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const link = useChat((s) => s.link);
  const [shown, setShown] = useState<BarWords | null>(null);
  useEffect(() => {
    const words = barWordsFor(link);
    if (words === null) {
      setShown(null);
      return;
    }
    // already up (offline became unreachable): the words change in place; otherwise it waits a moment, so a blip says nothing
    setShown((was) => (was === null ? was : words));
    const timer = setTimeout(() => setShown(words), BAR_AFTER_MS);
    return () => clearTimeout(timer);
  }, [link]);
  if (shown === null) return null;
  const calm = reduced ? ReduceMotion.Always : ReduceMotion.Never;
  return (
    <View pointerEvents="none" style={[styles.lane, { top }]}>
      <Animated.View
        entering={FadeIn.duration(duration.quick).reduceMotion(calm)}
        exiting={FadeOut.duration(duration.quick).reduceMotion(calm)}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        testID="connection-bar"
        style={[styles.bar, { backgroundColor: colors.bg.surfaceRaised, borderColor: colors.border.subtle, boxShadow: elevation.pill }]}
      >
        <SymbolView name={GLYPHS[shown.glyph]} size={15} weight="medium" tintColor={colors.text.secondary} style={styles.glyph} />
        <Text variant="footnote" color="secondary" style={styles.line}>
          {shown.line}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  lane: { position: "absolute", start: 0, end: 0, alignItems: "center", paddingHorizontal: 16 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    maxWidth: 520,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  glyph: { width: 15, height: 15 },
  line: { flexShrink: 1, textAlign: "center" },
});
