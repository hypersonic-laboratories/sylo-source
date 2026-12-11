/**
 * What a finished task took, under its head: one quiet line ("12 min · 65 steps · 38M Sparks") and, on a tap, the rows behind it (./record.ts). Nothing for a
 * task without a record, and nothing while it goes. Plain text only.
 */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";
import { recordLine, recordRows } from "./record";
import type { Task } from "./task";

const NEXT: SymbolViewProps["name"] = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" };
const DOWN: SymbolViewProps["name"] = { ios: "chevron.down", android: "keyboard_arrow_down", web: "keyboard_arrow_down" };

export function TaskRecord({ task }: { task: Task }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const line = recordLine(task);
  if (line === undefined) return null;
  const rows = recordRows(task);
  return (
    <View style={styles.record} testID="task-record">
      <PressableScale
        onPress={() => setOpen((was) => !was)}
        accessibilityRole="button"
        accessibilityLabel={t`What it took: ${line}`}
        accessibilityState={{ expanded: open }}
        pressScale="press"
        containerStyle={styles.hit}
        testID="task-record-toggle"
      >
        <View style={styles.head}>
          <Text variant="footnote" color="tertiary" style={styles.grow}>
            {line}
          </Text>
          <Text variant="footnote" color="link">
            <Trans>Details</Trans>
          </Text>
          <SymbolView name={open ? DOWN : NEXT} size={12} weight="semibold" tintColor={colors.text.tertiary} />
        </View>
      </PressableScale>
      {open ? (
        <View style={styles.rows} testID="task-record-rows">
          {rows.map((row) => (
            <View key={row.label} style={styles.row}>
              <Text variant="footnote" color="secondary" style={styles.grow}>
                {row.label}
              </Text>
              <Text variant="footnote" style={styles.value}>
                {row.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  record: { gap: 4 },
  hit: { alignSelf: "stretch", minHeight: 44, justifyContent: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  rows: { gap: 6, paddingBottom: 6 },
  row: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  value: { fontVariant: ["tabular-nums"] },
});
