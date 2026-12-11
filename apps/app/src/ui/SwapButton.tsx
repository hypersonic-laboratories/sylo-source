/**
 * SwapButton: the ink pill (Button's primary look) whose label can change in place without a cut
 * (the old label rises −4 and fades, the new one rises from +4 after `swapGap`;
 * `quick` 150 on `swap`). Block width, so a label change never changes the pill (no twitch).
 *
 *   <SwapButton label={revealed ? 'Continue' : `Call me ${name}`} onPress={…} />
 *
 * Use it where one control's verb changes with the step ("Call me Sylo" → "Continue"); everywhere
 * else use <Button>. Labels that change on every keystroke (the name in "Call me …") swap without
 * motion: only a change of verb animates (`swapKey`).
 *
 * Composition: PressableScale (a11y, press beat) > View(row) > Animated.View(keyed label)
 */
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";

import type { HapticToken } from "../design/haptics";
import { distance } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { layout } from "../design/tokens";
import { useReducedMotion } from "../design/useReducedMotion";
import { pillRadius } from "./Button";
import { PressableScale } from "./PressableScale";
import { swapEnter, swapExit } from "./swap";
import { Text } from "./Text";
import { useFontScale } from "./useFontScale";

export type SwapButtonProps = {
  label: string;
  /** Changing this key plays the swap; label changes under the same key are instant. */
  swapKey?: string;
  onPress?: () => void;
  haptic?: HapticToken;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: ViewStyleProp;
};

export function SwapButton({ label, swapKey, onPress, haptic, accessibilityLabel, accessibilityHint, style }: SwapButtonProps) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  // at accessibility sizes a long label wraps instead of truncating, as Button's does: the
  // verb names what you agree to ("Call me Sylo"), so none of it may be cut off
  const fontScale = useFontScale();
  // why: a label is small, so `micro` 4 pt reads as a swap; `base` 8 would leave the pill's edge
  const travel = reduced ? 0 : distance.micro;
  return (
    <PressableScale
      onPress={onPress}
      haptic={haptic}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      containerStyle={[styles.block, style]}
      style={[styles.face, { borderRadius: pillRadius(fontScale), backgroundColor: theme.colors.bg.inverse, boxShadow: theme.elevation.pill }]}
    >
      <View style={styles.row}>
        {/* why: the first label is simply there; only later verbs swap in */}
        <LayoutAnimationConfig skipEntering>
          <Animated.View key={swapKey ?? "label"} entering={swapEnter(travel)} exiting={swapExit(travel)}>
            <Text variant="headline" align="center" numberOfLines={fontScale >= 1.3 ? undefined : 1} style={{ color: theme.colors.text.inverse }}>
              {label}
            </Text>
          </Animated.View>
        </LayoutAnimationConfig>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  block: { alignSelf: "stretch" },
  // why: a min height (not fixed) so the label never clips at accessibility text sizes
  face: {
    minHeight: layout.control,
    paddingVertical: 6,
    borderCurve: "continuous",
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
  },
  row: { paddingHorizontal: 24, alignItems: "center", justifyContent: "center" },
});
