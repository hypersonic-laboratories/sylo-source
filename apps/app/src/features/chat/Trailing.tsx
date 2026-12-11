/**
 * The composer's circle beside the mic: Send (the arrow), or Stop (the square) while a turn can be stopped. It is always drawn, and Send is quiet and not
 * pressable (read as dimmed by a screen reader, out of the Tab order) while there is nothing to send. What each mode draws is ./slot-look.ts.
 */
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, duration, useReducedMotion, useTheme } from "@/design";
import { PressableScale } from "@/ui";
import type { Mode } from "./composer-rules";
import { DISC, PRESS_BOX } from "./composer-targets";
import { circleOf, LIFT_MS, SWAP_MS, slotLook } from "./slot-look";
import { useLift } from "./use-lift";

const SLOT = DISC; // why: 34 pt ink circle inset 5 pt in a 44 pt capsule (KyKu); the press box is 44 (./composer-targets.ts)

export function Trailing({ mode, onPress, liftRef, name }: { mode: Mode; onPress: () => void; liftRef: { current: () => void }; name: string }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  // a send has lifted the arrow away; the clock in useLift ends it, so the arrow is never left away by a send that changes nothing
  const { lifted, lift } = useLift(mode, reduced);
  useEffect(() => {
    liftRef.current = lift;
  });

  const look = slotLook(mode, lifted, reduced);
  // a fixed slot swaps in place: the glyph that goes leaves over SWAP_MS, and the one that comes waits for it, then comes in over the same, from 0.9.
  // Reduce Motion keeps a calm 150 ms crossfade of the glyphs and the fill, with nothing moving
  const swap = reduced ? duration.quick : SWAP_MS;
  const after = (shown: 0 | 1) => (shown && !reduced ? SWAP_MS : 0);
  // a send lifts the arrow away over its own 160 ms
  const arrowFade = lifted && !reduced ? duration.quick : swap;
  const arrowMove = lifted && !reduced ? LIFT_MS : swap;
  const circle = circleOf(mode, name);
  const ink = !circle.disabled;
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityLabel={circle.label}
      accessibilityHint={circle.hint}
      disabled={circle.disabled}
      // the press box is the target: a slop past it would reach the field and the mic
      hitSlop={0}
      // nothing to send: the quiet circle is not a Tab stop
      focusable={!circle.disabled}
      containerStyle={PRESS_BOX}
      style={styles.slot}
      testID="composer-send"
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          {
            // the chat theme's colour (Settings → Appearance), the same as your bubbles
            backgroundColor: ink ? colors.bubble.meBg : colors.bg.muted,
            // a state change, not a press: the fill eases over 150 ms (tens/day), under Reduce Motion too
            transitionProperty: "backgroundColor",
            transitionDuration: duration.quick,
            transitionTimingFunction: cssEase.out,
          },
        ]}
      />
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          styles.center,
          {
            opacity: look.arrow.opacity,
            transform: [{ translateY: look.arrow.lift }, { scale: look.arrow.scale }],
            transitionProperty: ["opacity", "transform"],
            transitionDuration: [arrowFade, arrowMove],
            transitionDelay: after(look.arrow.opacity),
            transitionTimingFunction: cssEase.out,
          },
        ]}
      >
        <SymbolView
          name={{ ios: "arrow.up", android: "arrow_upward", web: "arrow_upward" }}
          size={16}
          weight="bold"
          tintColor={ink ? colors.bubble.meText : colors.text.tertiary}
        />
      </Animated.View>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          styles.center,
          {
            opacity: look.stop.opacity,
            transform: [{ scale: look.stop.scale }],
            transitionProperty: ["opacity", "transform"],
            transitionDuration: swap,
            transitionDelay: after(look.stop.opacity),
            transitionTimingFunction: cssEase.out,
          },
        ]}
      >
        <View style={[styles.stopGlyph, { backgroundColor: colors.bubble.meText }]} />
      </Animated.View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  slot: { width: SLOT, height: SLOT, borderRadius: SLOT / 2, overflow: "hidden" },
  center: { alignItems: "center", justifyContent: "center" },
  stopGlyph: { width: 11, height: 11, borderRadius: 2.5, borderCurve: "continuous" },
});
