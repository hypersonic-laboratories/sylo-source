/**
 * The header: the period's title between two arrows with the dates under it, and Day / Week / Month / Year as four pills, the picked one filled.
 *
 *   ‹        This week         ›
 *          Oct 19 - 25
 *   ( Day ) [ Week ] ( Month ) ( Year )
 *
 * The arrows step one period; the next is dimmed on the current one, and the previous on the first. The pills keep the date and change how much
 * of it a period holds.
 */

import { t } from "@lingui/core/macro";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { type Mode, modes, type Period } from "./periods";

export const PeriodHeader = memo(function PeriodHeader({
  period,
  mode,
  canBack,
  canNext,
  onStep,
  onMode,
}: {
  period: Period;
  mode: Mode;
  canBack: boolean;
  canNext: boolean;
  onStep: (k: number) => void;
  onMode: (m: Mode) => void;
}) {
  useLanguageUpdates();
  const { title, sub } = period;
  return (
    <View style={styles.box}>
      <View style={styles.stepper}>
        <View style={{ opacity: canBack ? 1 : 0.35 }}>
          <GlassIconButton
            symbol="chevron.left"
            fallback="chevron_left"
            label={t`Previous`}
            disabled={!canBack}
            onPress={() => onStep(-1)}
            size={44}
            iconSize={16}
          />
        </View>
        <View style={styles.words} accessible accessibilityRole="header" accessibilityLabel={t`${title}, ${sub}`} accessibilityLiveRegion="polite">
          <Text variant="title.2" align="center" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={styles.tabular}>
            {period.title}
          </Text>
          <Text variant="footnote" color="secondary" align="center" numberOfLines={1} style={styles.tabular}>
            {period.sub}
          </Text>
        </View>
        <View style={{ opacity: canNext ? 1 : 0.35 }}>
          <GlassIconButton
            symbol="chevron.right"
            fallback="chevron_right"
            label={t`Next`}
            disabled={!canNext}
            onPress={() => onStep(1)}
            size={44}
            iconSize={16}
          />
        </View>
      </View>
      <ModePills mode={mode} onMode={onMode} />
    </View>
  );
});

/** Day / Week / Month / Year as four pills, the picked one filled. */
export function ModePills({ mode, onMode }: { mode: Mode; onMode: (m: Mode) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.pills} accessibilityRole="radiogroup" accessibilityLabel={t`Show by`}>
      {modes().map((each) => {
        const on = each.id === mode;
        return (
          <PressableScale
            key={each.id}
            onPress={() => onMode(each.id)}
            pressScale="pressSmall"
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={each.label}
            hitSlop={{ top: 4, bottom: 4 }}
            style={[styles.pill, { backgroundColor: on ? colors.bg.inverse : colors.bg.sunken, borderColor: on ? colors.bg.inverse : colors.border.subtle }]}
          >
            <Text variant="subheadline.strong" style={{ color: on ? colors.text.inverse : colors.text.secondary }}>
              {each.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 14 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  words: { flex: 1, alignItems: "center" },
  pills: { flexDirection: "row", justifyContent: "center", gap: 8, flexWrap: "wrap" },
  pill: {
    minHeight: 36,
    minWidth: 64,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});
