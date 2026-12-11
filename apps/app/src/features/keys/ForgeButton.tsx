/**
 * ForgeButton: "Make my keys", the deep CTA (once per flow), in two variants (⚑ A/B):
 *   hold — press and hold 1.2 s; a light fill follows the hold under your finger while the ring on the
 *          stage closes; letting go early drains it fast (slow where you decide, fast where it answers).
 *   tap  — a plain tap.
 * Clay press: the face sinks into a well on touch-down (inset shade crossfades in).
 * While held, the label stays full white and swaps to "Keep holding" (the fill shows the progress);
 * once the keys are being made the fill fades, so the label never sits on a washed-out face, and the
 * face is busy as Button's is: the label dims and stays, a spinner at the trailing edge.
 * Accessibility sizes: the label wraps (as Button's does) on a face whose corners stay a pill's.
 * Haptics: none from the button itself; the screen fires the one `arm` per action.
 * VoiceOver: one button; activating it makes the keys (a hold isn't required of anyone).
 *
 * Composition: PressableScale > [glow · gradient · lip · hold fill · well] · label
 */
import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig, type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import { angleToPoints, cssEase, distance, duration, layout, material, syloLight, useReducedMotion, useTheme } from "@/design";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, pillRadius, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";

const POINTS = angleToPoints(syloLight.deepCta.angle);
/** Busy: the label dims as Button's does (it stays, so the width never changes). */
const BUSY_DIM = 0.45;

export type ForgeButtonProps = {
  label: string;
  variant: "hold" | "tap";
  /** 0..1 hold progress (drives the fill). */
  progress: SharedValue<number>;
  busy?: boolean;
  onHoldStart?: () => void;
  onHoldEnd?: () => void;
  /** Tap variant, or any activation from assistive tech. */
  onActivate: () => void;
  accessibilityHint?: string;
};

export function ForgeButton({ label, variant, progress, busy, onHoldStart, onHoldEnd, onActivate, accessibilityHint }: ForgeButtonProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const corner = pillRadius(fontScale, layout.hero);
  const [pressed, setPressed] = useState(false);
  const fill = useAnimatedStyle(() => ({ transform: [{ scaleX: Math.max(0.0001, progress.get()) }] }));
  const holdingNow = variant === "hold" && pressed && !busy;
  const shown = holdingNow ? t`Keep holding` : label;
  const travel = reduced ? 0 : distance.micro;

  return (
    <PressableScale
      onPressIn={() => {
        setPressed(true);
        if (variant === "hold" && !busy) onHoldStart?.();
      }}
      onPressOut={() => {
        setPressed(false);
        if (variant === "hold" && !busy) onHoldEnd?.();
      }}
      onPress={variant === "tap" && !busy ? onActivate : undefined}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy: !!busy }}
      accessibilityActions={[{ name: "activate" }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "activate" && !busy) onActivate();
      }}
      containerStyle={styles.block}
      style={[styles.face, { borderRadius: corner, boxShadow: theme.elevation.cta }]}
    >
      <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: corner }]} pointerEvents="none">
        <LinearGradient
          colors={syloLight.deepCta.label.colors as unknown as [string, string, ...string[]]}
          locations={syloLight.deepCta.label.locations as unknown as [number, number, ...number[]]}
          start={POINTS.start}
          end={POINTS.end}
          style={StyleSheet.absoluteFill}
        />
        {/* the hold: a soft light fills from the leading edge (childless absolute layer; transform only) */}
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            styles.fill,
            fill,
            // why: once the hold has done its job the fill steps aside (150 ms) so the label keeps contrast
            { opacity: busy ? 0 : 1, transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
          ]}
        />
        <View style={[StyleSheet.absoluteFill, styles.clip, styles.lip, { borderRadius: corner }]} />
        {/* clay press: the face sinks into a well while touched (a crossfaded inset layer) */}
        <View style={[StyleSheet.absoluteFill, styles.clip, styles.well, { borderRadius: corner, opacity: pressed ? 1 : 0 }]} />
      </View>
      {/* the label's own swap ("Keep holding") animates; when the whole button leaves, the label
          goes with it (an exit of its own left it floating on a stripped, black face for 2 frames) */}
      <LayoutAnimationConfig skipExiting>
        <Animated.View key={shown} entering={swapEnter(travel)} exiting={swapExit(travel)} style={{ opacity: busy ? BUSY_DIM : 1 }}>
          <Text variant="headline" align="center" style={styles.label} numberOfLines={fontScale >= 1.3 ? undefined : 1}>
            {shown}
          </Text>
        </Animated.View>
      </LayoutAnimationConfig>
      {busy ? <ActivityIndicator color={material.text.onGradient} size="small" style={styles.spinner} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  block: { alignSelf: "stretch" },
  face: { minHeight: layout.hero, borderCurve: "continuous", justifyContent: "center", alignItems: "center", paddingHorizontal: 28, paddingVertical: 6 },
  clip: { overflow: "hidden", borderCurve: "continuous" },
  // why .12: white over the deep gradient's lilac middle; more and the white label loses its 4.5:1
  fill: { backgroundColor: "rgba(255,255,255,0.12)", transformOrigin: "left center" },
  lip: { boxShadow: material.overlay.lip },
  well: { boxShadow: material.overlay.well },
  label: { color: material.text.onGradient },
  spinner: { position: "absolute", end: 18 },
});
