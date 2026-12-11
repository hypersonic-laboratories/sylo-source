/**
 * Fuse: how long is left to take something back, as a small ring beside the act that takes it back (polish #18). The ring is whole when the time starts
 * and burns down clockwise from the top to nothing as it runs out, at the clock's own pace (linear). An Undo toast's (ui/Toast.tsx) and a held action's
 * Cancel (features/chat/held/HeldDock.tsx) carry one.
 *
 *   const left = useSharedValue(1);
 *   left.set(withTiming(0, { duration: 6000, easing: Easing.linear }));
 *   <Fuse left={left} color={colors.text.link} />
 *
 * Not a bar along the toast's edge: an edge in a colour reads as a side marker, and the ring sits on the act it is about. Decorative: the words say what
 * can be taken back, and a screen reader is given the long life a toast keeps for it. The ring's arc is its dash, moved per frame on the UI thread: a
 * 14 pt shape with nothing in it, drawn again without a layout. Reduce Motion keeps it: it carries the time left, and it moves slowly, without travel.
 */
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedProps } from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { withAlpha } from "../design/color";
import { AROUND, FUSE, fuseOffset, R, STROKE } from "./fuse-ring";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

export function Fuse({ left, color }: { left: SharedValue<number> /** The act's own colour: the arc in it, the track in a fifth of it. */; color: string }) {
  const arc = useAnimatedProps(() => ({ strokeDashoffset: fuseOffset(left.get()) }));
  return (
    <View pointerEvents="none" style={styles.ring} {...HIDDEN}>
      {/* turned a quarter back, so the arc starts at the top and burns clockwise */}
      <Svg width={FUSE} height={FUSE} style={styles.turn}>
        <Circle cx={FUSE / 2} cy={FUSE / 2} r={R} stroke={withAlpha(color, 0.2)} strokeWidth={STROKE} fill="none" />
        <AnimatedCircle
          animatedProps={arc}
          cx={FUSE / 2}
          cy={FUSE / 2}
          r={R}
          stroke={color}
          strokeWidth={STROKE}
          strokeDasharray={`${AROUND} ${AROUND}`}
          strokeLinecap="round"
          fill="none"
        />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: { width: FUSE, height: FUSE },
  turn: { transform: [{ rotate: "-90deg" }] },
});
