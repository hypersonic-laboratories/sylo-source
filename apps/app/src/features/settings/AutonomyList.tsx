/**
 * Settings → Autonomy's levels as a radio list (the picker before the slider, kept as it was for RELEASE.settings.autonomySlider = false):
 * one card, a row per level (an emoji and its name, its one line under it), the chosen one with a filled check, Transcendence's in its
 * gradient. What the level is and what a press does come from ./AutonomyLevels, which draws this or ./autonomy-slider.
 */
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { material, syloLight, useTheme } from "@/design";
import type { AutonomyView } from "@/features/autonomy/words";
import { LEVEL } from "@/features/onboarding/autonomy/copy";
import type { Autonomy } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";

import { levelRows } from "./autonomy-levels";
import { Group } from "./parts";

const DEEP = syloLight.deepCta.label.colors as unknown as [string, string, ...string[]];
const DEEP_AT = syloLight.deepCta.label.locations as unknown as [number, number, ...number[]];
const CHECK = { ios: "checkmark", android: "check", web: "check" } as const;
const SIZE = 24;

function Deep({ children }: { children: ReactNode }) {
  return (
    <View style={[styles.mark, { overflow: "hidden" }]}>
      <LinearGradient colors={DEEP} locations={DEEP_AT} start={{ x: 0, y: 0.4 }} end={{ x: 1, y: 0.6 }} style={StyleSheet.absoluteFill} />
      {children}
    </View>
  );
}

/** The mark of a row: an empty ring, or a filled check (the accent, or Transcendence's gradient). */
function Mark({ level, on }: { level: Autonomy; on: boolean }) {
  const { colors } = useTheme();
  if (!on) return <View style={[styles.mark, { borderWidth: 1.5, borderColor: colors.border.strong }]} />;
  const check = <SymbolView name={CHECK} size={13} weight="bold" tintColor={material.text.onGradient} />;
  return level === "transcendence" ? <Deep>{check}</Deep> : <View style={[styles.mark, { backgroundColor: colors.accent.solid }]}>{check}</View>;
}

export function AutonomyList({ view, press }: { view: AutonomyView; press: (level: Autonomy) => void }) {
  return (
    <View accessibilityRole="radiogroup">
      <Group plain>
        {levelRows(view.level).map((row) => (
          <PressableScale
            key={row.level}
            onPress={() => press(row.level)}
            pressScale="pressLarge"
            disabled={view.disabled}
            accessibilityRole="radio"
            accessibilityState={{ checked: row.checked, disabled: view.disabled }}
            accessibilityLabel={`${LEVEL[row.level].title}. ${row.line}`}
            testID={`autonomy-${row.level}`}
            style={styles.row}
          >
            <Mark level={row.level} on={row.checked} />
            <View style={styles.grow}>
              <Text variant="body" style={row.checked ? styles.on : undefined}>
                {`${row.emoji} ${LEVEL[row.level].title}`}
              </Text>
              <Text variant="footnote" color="secondary">
                {row.line}
              </Text>
            </View>
          </PressableScale>
        ))}
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingHorizontal: 16, paddingVertical: 12 },
  grow: { flex: 1, gap: 2 },
  mark: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: "center", justifyContent: "center" },
  on: { fontWeight: "600" },
});
