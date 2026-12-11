/**
 * StampCard: the receipt the key forge settles into (indicators become receipts).
 * "Made on this iPhone", the claims-matrix line, and the date on a line of its own (a receipt's
 * timestamp; on one line with the title it broke "Oct 4, / 2026"), with a clay wax seal stamped
 * onto it. ("Only you hold these." waits for the key-custody model.)
 *
 * Beats (play = true):
 *   0      card rises 8 pt + fades in (250 `out`)
 *   +200   the seal comes down: scale 1.4 -> 1, −16° -> −6°, opacity in (170 `out`: a press is fast)
 *   +370   contact: `success` haptic on this frame; squash (x 1.12 / y .86) then `plush` back;
 *          the card dips 1.5 pt under the press and returns on `settle`
 *   +420   one 600 ms sheen across the card (`sylo`)
 * Reduce Motion: everything fades (200 ms); the haptic still lands when the seal appears.
 *
 * Composition: Animated card (surface, rim) > [seal slot > WaxSeal] · text column · sheen (clipped)
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withDelay, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { distance, duration, ease, haptic, material, ms, radius, springs, useTheme } from "@/design";
import { familyWord } from "@/features/settings/account-lines";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { WaxSeal } from "@/ui/WaxSeal";

export type StampCardProps = {
  family: string;
  madeOn: string;
  play: boolean;
  reduced: boolean;
  /** The signed-in build's receipt: its own headline ("Made on this iPhone") in place of the family's. */
  title?: string;
  /** The signed-in build's receipt: what is true of the keys (where they live, what an approval asks), in place of the prototype's line. */
  lines?: readonly string[];
};

const SEAL = 56;

export function StampCard({ family, madeOn, play, reduced, title, lines }: StampCardProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const familyName = familyWord(family);
  const { colors: c } = theme;
  const enter = useSharedValue(play ? 0 : 1);
  const drop = useSharedValue(play ? 0 : 1);
  const squash = useSharedValue(0);
  const dip = useSharedValue(0);
  const sheen = useSharedValue(play ? -1 : 2);
  const [w, setW] = useState(0);

  useEffect(() => {
    if (!play) return;
    const fade = { duration: ms(duration.crossfade), easing: ease.out, reduceMotion: ReduceMotion.Never };
    enter.set(withTiming(1, reduced ? fade : { duration: ms(duration.fast), easing: ease.out }));
    const land = () => {
      "worklet";
      scheduleOnRN(haptic, "success");
      if (reduced) return;
      squash.set(withSequence(withTiming(1, { duration: ms(70), easing: ease.out }), withSpring(0, springs.plush)));
      dip.set(withSequence(withTiming(1.5, { duration: ms(70), easing: ease.out }), withSpring(0, springs.settle)));
      sheen.set(withDelay(ms(50), withTiming(1.5, { duration: ms(600), easing: ease.sylo })));
    };
    drop.set(
      withDelay(
        ms(200),
        withTiming(1, reduced ? fade : { duration: ms(170), easing: ease.out }, (done) => {
          "worklet";
          if (done) land();
        }),
      ),
    );
  }, [play, reduced, enter, drop, squash, dip, sheen]);

  const cardStyle = useAnimatedStyle(() => ({
    opacity: enter.get(),
    transform: [{ translateY: (reduced ? 0 : distance.base * (1 - enter.get())) + dip.get() }],
  }));
  const sealStyle = useAnimatedStyle(() => {
    const d = drop.get();
    const k = squash.get();
    return {
      opacity: Math.min(1, d * 1.6),
      transform: reduced ? [] : [{ scale: 1.4 - 0.4 * d }, { rotate: `${-16 + 10 * d}deg` }, { scaleX: 1 + 0.12 * k }, { scaleY: 1 - 0.14 * k }],
    };
  });
  const sheenStyle = useAnimatedStyle(() => ({ transform: [{ translateX: sheen.get() * w }, { skewX: "-18deg" }] }));

  return (
    <Animated.View
      accessible
      accessibilityLabel={
        lines === undefined
          ? t`Made on this ${familyName}, ${madeOn}. Your keys are made on this device.`
          : [title ?? t`Made on this ${familyName}`, madeOn, ...lines].map((part) => part.replace(/\.$/, "")).join(". ")
      }
      style={[styles.card, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }, cardStyle]}
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
    >
      <View style={[StyleSheet.absoluteFill, styles.clip]} pointerEvents="none">
        <Animated.View style={[styles.sheen, sheenStyle]}>
          <LinearGradient
            colors={["rgba(255,255,255,0)", material.overlay.sheen[theme.isDark ? 1 : 0], "rgba(255,255,255,0)"]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </View>
      <Animated.View style={[styles.seal, sealStyle]}>
        <WaxSeal size={SEAL} />
      </Animated.View>
      <View style={styles.text}>
        <Text variant="headline">{title ?? t`Made on this ${familyName}`}</Text>
        {lines === undefined ? (
          // the privacy line we can stand behind; "keys only you hold" waits for the custody model
          <Text variant="subheadline" color="secondary">
            <Trans>Your keys are made on this device.</Trans>
          </Text>
        ) : (
          lines.map((line) => (
            <Text key={line} variant="subheadline" color="secondary">
              {line}
            </Text>
          ))
        )}
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {madeOn}
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 16,
    // the seal is round: 14 at its side reads as the 16 at the words' end
    paddingStart: 14,
    paddingEnd: 16,
    borderRadius: radius.card,
    borderCurve: "continuous",
  },
  clip: { borderRadius: radius.card, overflow: "hidden", borderCurve: "continuous" },
  sheen: { position: "absolute", top: -10, bottom: -10, width: "40%", left: 0 },
  seal: { width: SEAL, height: SEAL },
  text: { flex: 1, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
