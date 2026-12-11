/**
 * "Jump to latest": a small glass circle above the composer, shown only when the end of the
 * conversation is out of view (KyKu "New reply" pill, reduced to a glyph: the transcript never
 * yanks you down while you read, so this is how you get back). Enters at full opacity with an 8 pt
 * rise and .9 → 1 on `snap`; leaves as a cut (glass never fades). Reduce Motion: the cut alone.
 * Hidden, it takes no touches, no Tab stop and no place in a screen reader's tree.
 * `fresh`: something new came in below since you scrolled up: a small accent dot on the circle's
 * shoulder (a cut in and out, as the glass), and the label says so.
 */

import { t } from "@lingui/core/macro";
import { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { distance, springs, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { GlassIconButton, HiddenScope, hiddenProps } from "@/ui";

export function JumpToLatest({ visible, fresh = false, onPress }: { visible: boolean; fresh?: boolean; onPress: () => void }) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const { colors } = useTheme();
  const rise = useSharedValue(visible ? 0 : 1);
  useEffect(() => {
    // why asymmetric: glass never fades (ui/Glass.tsx), so it leaves as a cut and arrives with a rise
    rise.set(visible ? withSpring(0, springs.snap) : 1);
  }, [visible, rise]);
  const s = useAnimatedStyle(() => {
    const r = reduced ? 0 : rise.get();
    return { transform: [{ translateY: r * distance.base }, { scale: 1 - 0.1 * r }] };
  });
  return (
    <Animated.View
      // hidden: no pointer, no Tab stop, nothing for a screen reader (ui/hidden), for the circle and the dot alike
      {...hiddenProps(!visible, "box-none")}
      // opacity only ever jumps 0 ↔ 1, on the commit that shows or hides it
      style={[styles.wrap, { opacity: visible ? 1 : 0 }, s]}
    >
      <HiddenScope hidden={!visible}>
        <GlassIconButton
          symbol="arrow.down"
          fallback="arrow_downward"
          label={fresh ? t`New messages below. Jump to the latest` : t`Jump to the latest`}
          onPress={onPress}
          size={40}
        />
        {fresh ? <Animated.View pointerEvents="none" style={[styles.dot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.canvas }]} /> : null}
      </HiddenScope>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "center", marginBottom: 10 },
  // on the circle's upper shoulder, ringed in the canvas so it reads apart from the glass
  dot: { position: "absolute", top: 1, end: 1, width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
});
