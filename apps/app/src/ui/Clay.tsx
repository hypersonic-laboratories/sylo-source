/**
 * Clay: the pastel clay illustrations, with an optional `clayPop` entrance.
 *
 *   <Clay name="keys" size={72} />
 *   <Clay name="ill-privacy" size={160} pop />          // once per view, on `plush`
 *
 * clayPop: scale .9 + rotate −4° + opacity 0 -> rest on the `plush` spring. Never idle-loops.
 * Reduce Motion: opacity only (200 ms `out`). Decorative by default (hidden from VoiceOver) unless
 * an accessibilityLabel is given.
 *
 * Note: the current files are 2x masters, sharp up to `px / 2` pt; larger sizes soften (README).
 */
import { Image } from "expo-image";
import { useEffect } from "react";

import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";

import { ease, ms, springs } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useReducedMotion } from "../design/useReducedMotion";
import { type ClayName, clayAssets } from "./assets";

export type ClayProps = {
  name: ClayName;
  /** Rendered size in pt. Defaults to the master's sharp size (px / 2). */
  size?: number;
  pop?: boolean;
  /** Delay before the pop (ms). */
  delay?: number;
  accessibilityLabel?: string;
  style?: ViewStyleProp;
};

export function Clay({ name, size, pop = false, delay = 0, accessibilityLabel, style }: ClayProps) {
  const asset = clayAssets[name];
  const dim = size ?? asset.px / 2;
  const reduced = useReducedMotion();
  const p = useSharedValue(pop ? 0 : 1);
  const o = useSharedValue(pop ? 0 : 1);

  useEffect(() => {
    if (!pop) return;
    // why: clay is the one place `plush` overshoot is allowed; it lands like a soft object
    o.set(withDelay(ms(delay), withTiming(1, { duration: ms(200), easing: ease.out })));
    p.set(reduced ? 1 : withDelay(ms(delay), withSpring(1, springs.plush)));
  }, [pop, delay, reduced, o, p]);

  const anim = useAnimatedStyle(() => {
    const k = p.get();
    return {
      opacity: o.get(),
      transform: [{ scale: 0.9 + 0.1 * k }, { rotate: `${-4 * (1 - k)}deg` }],
    };
  });

  return (
    <Animated.View
      style={[{ width: dim, height: dim }, anim, style]}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityLabel ? "image" : undefined}
      importantForAccessibility={accessibilityLabel ? "yes" : "no-hide-descendants"}
      accessibilityElementsHidden={!accessibilityLabel}
    >
      <Image source={asset.source} style={{ width: dim, height: dim }} contentFit="contain" transition={0} />
    </Animated.View>
  );
}
