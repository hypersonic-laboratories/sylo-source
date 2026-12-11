/**
 * The parts both ways of importing stand on: the apps to bring memories in from (the same row in the quick way and the deep one), a card, and a
 * step (its number or symbol, what to do, and the button that does it).
 *
 *   [ChatGPT] [Claude] [Gemini] [Muse] [Hermes] [Other]      (three and three where six don't fit)
 *   ┌ ① Copy the prompt                 [Copy]  ┐
 *   └───────────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { EvenOptions, PressableScale, Text } from "@/ui";
import { useFontScale } from "@/ui/useFontScale";
import { AssistantLogo } from "../AssistantLogo";
import { IMPORT_PICK, type ImportFrom } from "../assistants";
import { LOGO, logoCellWidth, RING_PAD, RING_WIDTH, STRIP_GAP, STRIP_ROW_GAP } from "./logo-strip";

export const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/**
 * The apps to choose from, as their own logos: one is chosen at a time. `locked`: something is on its way, and the choice stays as it is. All on one
 * line where they fit, else full rows (./logo-strip.ts), so no ring overlaps the next and no name is cut, at any width or text size.
 */
export function ProviderRow({ value, onPick, locked = false }: { value: ImportFrom; onPick: (from: ImportFrom) => void; locked?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const name = (f: ImportFrom) => (f === "Another app" ? t`Other` : f);
  const cell = logoCellWidth(IMPORT_PICK.map(name), { size: typeScale.caption.fontSize, scale: fontScale });
  return (
    <EvenOptions
      widths={IMPORT_PICK.map(() => cell)}
      gap={STRIP_GAP}
      rowGap={STRIP_ROW_GAP}
      fillRow
      overflow="stack"
      style={locked && styles.locked}
      pointerEvents={locked ? "none" : "auto"}
      accessibilityRole="radiogroup"
    >
      {() =>
        IMPORT_PICK.map((f) => (
          <PressableScale
            key={f}
            onPress={() => onPick(f)}
            haptic={value === f ? undefined : "select"}
            pressScale="pressSmall"
            accessibilityRole="radio"
            accessibilityState={{ checked: value === f }}
            accessibilityLabel={name(f)}
            containerStyle={styles.flex}
            style={styles.logo}
          >
            <View style={[styles.ring, { borderColor: value === f ? colors.accent.solid : "transparent" }]}>
              <AssistantLogo from={f} size={LOGO} />
            </View>
            <Text
              variant="caption"
              numberOfLines={1}
              style={{ color: value === f ? colors.text.primary : colors.text.secondary, fontWeight: value === f ? "600" : "400" }}
            >
              {name(f)}
            </Text>
          </PressableScale>
        ))
      }
    </EvenOptions>
  );
}

/** A card: rows on a surface, with hairlines between them where the caller puts `Hairline`. */
export function Card({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  const { colors } = useTheme();
  return <View style={[styles.card, { backgroundColor: colors.bg.surface }, lit && { boxShadow: `inset 0 0 0 2px ${colors.accent.solid}` }]}>{children}</View>;
}

export function Hairline({ flush = false }: { flush?: boolean }) {
  const { colors } = useTheme();
  return <View style={[styles.hairline, flush && styles.hairlineFlush, { backgroundColor: colors.separator }]} />;
}

/**
 * One step, one action: its number (a check once done) or its symbol, what to do, and the button that does it.
 *
 *   ①  Copy the prompt                       [ Copy ]
 */
export function StepRow({
  n,
  symbol,
  title,
  line,
  done = false,
  action,
}: {
  n?: number;
  symbol?: SymbolViewProps["name"];
  title: string;
  line?: string;
  done?: boolean;
  action?: { label: string; onPress: () => void; done?: boolean; primary?: boolean; external?: boolean; disabled?: boolean; hint?: string };
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const off = action?.disabled === true;
  return (
    <View style={styles.row}>
      <View style={[styles.num, { backgroundColor: done ? colors.accent.solid : colors.bg.sunken }]}>
        {done ? (
          <Animated.View entering={FadeIn.duration(160)}>
            <SymbolView name={sym("checkmark", "check")} size={11} weight="bold" tintColor={colors.text.inverse} />
          </Animated.View>
        ) : symbol ? (
          <SymbolView name={symbol} size={13} weight="semibold" tintColor={colors.text.secondary} />
        ) : (
          <Text variant="caption.strong" color="secondary">
            {String(n)}
          </Text>
        )}
      </View>
      <View style={[styles.flex, styles.words]}>
        <Text variant="body">{title}</Text>
        {line ? (
          <Text variant="footnote" color="secondary">
            {line}
          </Text>
        ) : null}
      </View>
      {action ? (
        <PressableScale
          onPress={off ? undefined : action.onPress}
          disabled={off}
          pressScale="pressSmall"
          accessibilityRole={action.external ? "link" : "button"}
          accessibilityLabel={action.label}
          accessibilityHint={action.external ? t`Opens it outside Sylo` : action.hint}
          accessibilityState={{ disabled: off }}
          hitSlop={6}
          style={[
            styles.pill,
            { backgroundColor: off ? colors.bg.sunken : action.primary ? colors.bg.inverse : action.done ? colors.status.successSubtle : colors.bg.sunken },
          ]}
        >
          <Text
            variant="subheadline.strong"
            style={{
              color: off ? colors.text.tertiary : action.primary ? colors.text.inverse : action.done ? colors.status.successText : colors.text.primary,
            }}
          >
            {action.label}
          </Text>
          {action.external ? <SymbolView name={sym("arrow.up.right", "north_east")} size={11} weight="bold" tintColor={colors.text.primary} /> : null}
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  locked: { opacity: 0.4 },
  logo: { alignItems: "center", gap: 8 },
  // the chosen logo's ring: 2 pt, 3 pt clear of the tile
  ring: { padding: RING_PAD, borderWidth: RING_WIDTH, borderRadius: 18, borderCurve: "continuous" },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 56 },
  hairlineFlush: { marginStart: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 60, paddingStart: 16, paddingEnd: 12, paddingVertical: 8 },
  words: { gap: 1 },
  num: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minWidth: 72,
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: radius.full,
    borderCurve: "continuous",
    justifyContent: "center",
  },
});
