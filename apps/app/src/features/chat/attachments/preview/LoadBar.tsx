/** The bar of a file on its way: a thin track filled as bytes come, and the percent under it. Appears only after SETTLE_MS, so a quick file shows none. */

import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { Text } from "@/ui";
import { barFill, percentOf, SETTLE_MS } from "./loading";

/** True once `ms` have passed since it mounted. */
export function useAfter(ms: number): boolean {
  const [late, setLate] = useState(ms <= 0);
  useEffect(() => {
    if (ms <= 0) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return late;
}

/** `fraction` absent: the size is not known yet and the bar says only that it is working (no fill). `onDark`: drawn on the lightbox's black. */
export function LoadBar({ fraction, width, onDark = false }: { fraction?: number | undefined; width: number; onDark?: boolean }) {
  const { colors } = useTheme();
  const shown = useAfter(SETTLE_MS);
  if (!shown) return <View style={{ width, height: 22 }} />;
  const percent = fraction === undefined ? undefined : percentOf(fraction);
  const track = onDark ? "rgba(255,255,255,.16)" : colors.bg.sunken;
  const fill = onDark ? "#FFFFFF" : colors.accent.solid;
  return (
    <View
      style={[styles.box, { width }]}
      accessibilityRole="progressbar"
      accessibilityLabel={t`Opening`}
      {...(percent === undefined ? null : { accessibilityValue: { min: 0, max: 100, now: percent } })}
      testID="preview-progress"
    >
      <View style={[styles.track, { backgroundColor: track }]}>
        <View style={[styles.fill, { backgroundColor: fill, width: `${Math.round(barFill(fraction ?? 0) * 100)}%` }]} testID="preview-progress-fill" />
      </View>
      <Text variant="footnote" color={onDark ? undefined : "secondary"} style={onDark ? styles.darkWords : styles.words}>
        {percent === undefined ? " " : `${percent}%`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6, alignItems: "center" },
  track: { height: 3, borderRadius: 2, overflow: "hidden", alignSelf: "stretch" },
  fill: { height: 3, borderRadius: 2 },
  words: { fontVariant: ["tabular-nums"] },
  darkWords: { fontVariant: ["tabular-nums"], color: "rgba(255,255,255,.7)" },
});
