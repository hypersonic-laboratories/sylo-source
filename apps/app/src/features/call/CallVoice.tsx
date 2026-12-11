/**
 * Who's on the line, drawn two ways:
 *
 *   CallAvatar   the full call screen: your Sylo (the character you chose) on the phone. It holds the
 *                handset to its ear and listens while they talk or the line rings, and talks into it
 *                when it speaks, soft rings of Sylo Light rippling out while the sentence lasts.
 *                The call ended: it puts the phone down.
 *   PhoneBadge   everywhere the call is small (the call in the nav, the card, the card tucked away,
 *                the nav's menu): a phone in a disc, not the character again. Live: your accent, a slow
 *                pulse while the line rings. Ended: the quiet control face.
 *
 * Decorative: the screen says who is talking in words. Reduce Motion: no rings, no pulse; the
 * character holds its pose (SyloPresence's rule).
 */
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from "react-native-reanimated";

import { syloLightKeys, useLivingCalm, useLivingMotion, useTheme } from "@/design";
import { SyloPresence } from "@/presence";

import { useCallTheme } from "./theme";

export type VoiceMode = "sylo" | "them" | "dialing" | "still";

/** Your Sylo on the phone. `size`: the window's diameter; with rings, the box keeps room for them to spread. */
export function CallAvatar({ size, mode, rings = true }: { size: number; mode: VoiceMode; rings?: boolean }) {
  const reduced = useLivingCalm();
  const pose = mode === "sylo" ? "phoneTalk" : mode === "still" ? "idle" : "phone";
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.box, rings ? { width: size * 1.5, height: size * 1.5 } : { width: size, height: size }]}
    >
      {rings && mode === "sylo" && !reduced ? <Rings size={size} /> : null}
      <SyloPresence size={size} pose={pose} ring="idle" accessibilityLabel="" />
    </View>
  );
}

/** Three soft rings of Sylo Light (blue, lilac, coral) leaving the window in turn while Sylo talks. */
function Rings({ size }: { size: number }) {
  const { isDark } = useTheme();
  const keys = isDark ? syloLightKeys.signature.dark : syloLightKeys.signature.light;
  return (
    <>
      {keys.map((c, i) => (
        <Ring key={c} size={size} color={c} delay={i * 520} />
      ))}
    </>
  );
}

function Ring({ size, color, delay }: { size: number; color: string; delay: number }) {
  const t = useSharedValue(0);
  // the rings leave only while the screen is in front and the app is in the foreground; otherwise they rest spent (invisible) and nothing runs
  const living = useLivingMotion();
  useEffect(() => {
    if (!living) {
      t.set(1);
      return;
    }
    t.set(0);
    t.set(withDelay(delay, withRepeat(withTiming(1, { duration: 1560, easing: Easing.out(Easing.quad) }), -1, false)));
    return () => cancelAnimation(t);
  }, [delay, living, t]);
  const style = useAnimatedStyle(() => ({ opacity: 0.55 * (1 - t.get()), transform: [{ scale: 1 + 0.42 * t.get() }] }));
  const d = size * 1.02;
  return <Animated.View pointerEvents="none" style={[styles.ring, { width: d, height: d, borderRadius: d / 2, borderColor: color }, style]} />;
}

/** The call, small: a phone in a disc. `size`: the disc's diameter. */
export function PhoneBadge({ size, mode }: { size: number; mode: VoiceMode }) {
  const c = useCallTheme();
  const living = useLivingMotion();
  const pulse = useSharedValue(1);
  const ended = mode === "still";

  // ringing: the disc breathes, slowly; otherwise it holds
  useEffect(() => {
    cancelAnimation(pulse);
    if (mode === "dialing" && living) {
      pulse.set(
        withRepeat(
          withSequence(
            withTiming(0.55, { duration: 900, easing: Easing.inOut(Easing.quad) }),
            withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }),
          ),
          -1,
          false,
        ),
      );
    } else pulse.set(withTiming(1, { duration: 200 }));
  }, [mode, living, pulse]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.get() }));

  return (
    <Animated.View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { width: size, height: size, borderRadius: size / 2, backgroundColor: ended ? c.control : c.accent }, style]}
    >
      <SymbolView name={{ ios: "phone.fill", android: "call", web: "call" }} size={Math.round(size * 0.5)} tintColor={ended ? c.inkSoft : "#FFFFFF"} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center" },
  ring: { position: "absolute", borderWidth: 1.5 },
  badge: { alignItems: "center", justifyContent: "center" },
});
