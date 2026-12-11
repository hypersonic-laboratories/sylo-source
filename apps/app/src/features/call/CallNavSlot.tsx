/**
 * Where the real nav sits while there's a call (SyloNav, nav/sylonav; the iOS system tab bar hides itself instead: nav/NativeShell.ios.tsx `hidden`). While the call is docked the call nav takes the bar's place,
 * so the nav steps aside: invisible and taking no touches. As the call lifts off (or a floating card
 * reaches for the bar) it melts back in, rising the last few points as it comes (dock.ts navReveal).
 *
 * Always the same wrapper, call or not, so the nav never remounts (its lens keeps its place).
 */
import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { navReveal, useNavIsCall } from "./dock";

export function CallNavSlot({ children }: { children: ReactNode }) {
  const hidden = useNavIsCall();
  const style = useAnimatedStyle(() => {
    const r = navReveal.get();
    return { opacity: r, transform: [{ translateY: (1 - r) * 10 }] };
  });
  return (
    <Animated.View pointerEvents={hidden ? "none" : "box-none"} style={[StyleSheet.absoluteFill, style]}>
      {children}
    </Animated.View>
  );
}
