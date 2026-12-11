/**
 * KeyholeShield: the clay keyhole-shield from the hedgehog's paws (assets/clay/ill-privacy), drawn
 * as vectors so the keyhole can turn: lilac and peach halves, a pale sky rim, a sky keyhole. Used
 * as the face of the slide-to-approve thumb, where the keyhole turns 90° when the
 * slide arms, like a key in a lock.
 *
 *   <KeyholeShield size={32} turn={sharedValue0to1} />
 *
 * 32 pt is the clay floor: smaller, the pale halves read as a smudge. A 1 pt rim of the
 * clay's ink (30%) draws the silhouette on the clay-white thumb.
 *
 * The clay palette is the measured one and is theme-independent: clay is an object, it
 * looks the same in both themes, like the illustrations. Decorative (the control carries the label).
 */
import { useId } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";

import { material } from "../design/tokens";

// clay palette, sampled from ill-privacy's shield
const CLAY = material.clay.keyhole;
const INK = material.clay.ink;

// a 30 x 34 shield, split down the middle
const LEFT = "M15 2 C10.5 4.2 6 5.2 2 5.2 L2 15.2 C2 23.6 7.6 29.6 15 32.6 Z";
const RIGHT = "M15 2 C19.5 4.2 24 5.2 28 5.2 L28 15.2 C28 23.6 22.4 29.6 15 32.6 Z";
const RIM = "M15 2 C19.5 4.2 24 5.2 28 5.2 L28 15.2 C28 23.6 22.4 29.6 15 32.6 C7.6 29.6 2 23.6 2 15.2 L2 5.2 C6 5.2 10.5 4.2 15 2 Z";

export function KeyholeShield({ size = 30, turn }: { size?: number; turn?: SharedValue<number> }) {
  // why unique ids: on the web every <svg> shares one document, so two thumbs with the same
  // gradient id paint each other's (and a hidden one paints nothing)
  const uid = useId().replace(/:/g, "");
  const k = size / 30;
  const keyStyle = useAnimatedStyle(() => ({
    // why 90°: a quarter turn is how a key opens a lock; the keyhole IS the lock here
    transform: [{ rotate: `${90 * (turn ? turn.get() : 0)}deg` }],
  }));
  const key = 13 * k;
  return (
    <View style={{ width: size, height: size * (34 / 30) }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={size} height={size * (34 / 30)} viewBox="0 0 30 34">
        <Defs>
          <LinearGradient id={`kl${uid}`} x1="0" y1="0" x2="0.3" y2="1">
            <Stop offset={0} stopColor={CLAY.lilac} />
            <Stop offset={1} stopColor={CLAY.lilacShade} />
          </LinearGradient>
          <LinearGradient id={`kp${uid}`} x1="0" y1="0" x2="0.3" y2="1">
            <Stop offset={0} stopColor={CLAY.peach} />
            <Stop offset={1} stopColor={CLAY.peachShade} />
          </LinearGradient>
          <LinearGradient id={`kr${uid}`} x1="0" y1="0" x2="0" y2="1">
            <Stop offset={0} stopColor={CLAY.rim} />
            <Stop offset={1} stopColor={CLAY.rimShade} />
          </LinearGradient>
        </Defs>
        {/* the silhouette: a wider ink stroke under everything leaves a ~1 pt outline outside the rim */}
        <Path d={RIM} stroke={INK} strokeOpacity={0.3} strokeWidth={4.4} fill="none" strokeLinejoin="round" />
        <Path d={LEFT} fill={`url(#kl${uid})`} />
        <Path d={RIGHT} fill={`url(#kp${uid})`} />
        <Path d={RIM} stroke={`url(#kr${uid})`} strokeWidth={2.6} fill="none" strokeLinejoin="round" />
        {/* a soft top-left highlight sells the clay */}
        <Path d="M6 8 C9 7.6 11.5 6.8 14 5.6" stroke="#FFFFFF" strokeOpacity={0.55} strokeWidth={1.6} strokeLinecap="round" fill="none" />
      </Svg>
      <Animated.View style={[styles.key, { width: key, height: key, left: (size - key) / 2, top: size * (34 / 30) * 0.47 - key / 2 }, keyStyle]}>
        <Svg width={key} height={key} viewBox="0 0 13 13">
          <Circle cx={6.5} cy={4.6} r={3.1} fill={CLAY.keyShade} />
          <Path d="M5 6.6 L4.1 11 Q4 11.8 4.8 11.8 L8.2 11.8 Q9 11.8 8.9 11 L8 6.6 Z" fill={CLAY.keyShade} />
          <Circle cx={6.5} cy={4.6} r={1.4} fill={INK} opacity={0.35} />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  key: { position: "absolute" },
});
