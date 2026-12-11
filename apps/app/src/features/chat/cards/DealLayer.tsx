/**
 * DealLayer: the cards in the air, drawn above the header so they leave the hedgehog's paws.
 *
 * Each twin starts at the bust's centre at scale .6, tilted ±6°, transparent; it fades in over the
 * first 120 ms (`out`) while ONE number (p) carries it to its slot on the `release` spring: position,
 * scale and tilt are readings of p, so they arrive together and the spring's 1.5%
 * overshoot reads as the card settling onto the table. A `select` tick fires on the frame the card
 * reaches its slot (UI thread → expo-haptics; Pulsar would fire in-worklet, not in this binary).
 * On the spring's rest the real card takes over and the twin unmounts (one commit, no flash).
 */
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { ease, haptic, ms, springs } from "@/design";
import { useAgentName } from "@/presence";

import { type Flight, useDeal } from "./deal";
import { OptionCard } from "./options/OptionCard";

export function DealLayer() {
  const flights = useDeal((s) => s.flights);
  const origin = useDeal((s) => s.origin);
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  return (
    <View
      ref={ref}
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={() => ref.current?.measureInWindow((x, y) => setOffset({ x, y }))}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {origin ? flights.map((f) => <Twin key={f.key} flight={f} origin={origin} offset={offset} />) : null}
    </View>
  );
}

function Twin({ flight, origin, offset }: { flight: Flight; origin: { x: number; y: number }; offset: { x: number; y: number } }) {
  const name = useAgentName();
  const land = useDeal((s) => s.land);
  const { to, delay, tilt, endScale, endOpacity, tick, key } = flight;
  const dx = origin.x - (to.x + to.w / 2);
  const dy = origin.y - (to.y + to.h / 2);

  const p = useSharedValue(0);
  const o = useSharedValue(0);
  useEffect(() => {
    o.set(withDelay(ms(delay), withTiming(1, { duration: ms(120), easing: ease.out })));
    p.set(
      withDelay(
        ms(delay),
        // why `release`: the deal is a throw from the hedgehog's paws; 1.5% overshoot lands it softly
        withSpring(1, springs.release, (done) => {
          "worklet";
          if (done) scheduleOnRN(land, key);
        }),
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the tick lands with the card (the frame it first reaches its slot), not when the spring rests
  useAnimatedReaction(
    () => p.get() >= 0.985,
    (now, before) => {
      if (tick && now && !before) scheduleOnRN(haptic, "select");
    },
  );

  const style = useAnimatedStyle(() => {
    const k = p.get();
    const r = 1 - k;
    return {
      opacity: o.get() * (1 + (endOpacity - 1) * Math.min(1, k)),
      transform: [
        { translateX: dx * r },
        { translateY: dy * r },
        { rotate: `${tilt * r}deg` },
        // why .6: small enough to read as "from the hedgehog", big enough to stay legible in the air
        { scale: 0.6 + (endScale - 0.6) * k },
      ],
    };
  });

  return (
    <Animated.View style={[styles.twin, { left: to.x - offset.x, top: to.y - offset.y, width: to.w, height: to.h }, style]}>
      <OptionCard card={flight.card} pick={flight.pick} name={name} ghost />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  twin: { position: "absolute" },
});
