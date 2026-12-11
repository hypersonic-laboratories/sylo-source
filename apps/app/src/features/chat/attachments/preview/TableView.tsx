/**
 * A table you can read on a phone: CSV, TSV and each sheet of a workbook. The first row is the header. It scrolls sideways
 * as a whole and down by row (a virtualized list, so five thousand rows cost the few on screen); a long cell is cut to a
 * line (the full text is one tap away in Copy). Sheets of a workbook are chips above it.
 */

import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";
import { columnWidths, type Table } from "./csv";

const CHAR = 7.4;
const ROW = 36;

const shownRows = (rows: number) => plural(rows, { one: "Showing the first # row.", other: "Showing the first # rows." });

export function TableView({ sheets }: { sheets: { name: string; table: Table }[] }) {
  const { colors } = useTheme();
  const [at, setAt] = useState(0);
  const sheet = sheets[Math.min(at, sheets.length - 1)];
  const widths = useMemo(() => columnWidths(sheet.table.rows, sheet.table.columns).map((w) => Math.round(w * CHAR + 24)), [sheet]);
  const total = widths.reduce((a, b) => a + b, 0);
  const [head, ...body] = sheet.table.rows;
  return (
    <View style={styles.fill} testID="table-view">
      {sheets.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs} contentContainerStyle={styles.tabsRow} accessibilityRole="tablist">
          {sheets.map((s, i) => (
            <PressableScale
              key={`${s.name}-${i}`}
              onPress={() => setAt(i)}
              accessibilityRole="tab"
              accessibilityState={{ selected: i === at }}
              hitSlop={4}
              style={[styles.chip, { backgroundColor: i === at ? colors.accent.solid : colors.bg.muted }]}
            >
              <Text variant="subheadline" style={{ color: i === at ? colors.text.inverse : colors.text.primary }} numberOfLines={1}>
                {s.name}
              </Text>
            </PressableScale>
          ))}
        </ScrollView>
      ) : null}
      {sheet.table.rows.length === 0 ? (
        <View style={styles.empty}>
          <Text variant="body" color="secondary">
            <Trans>This sheet is empty.</Trans>
          </Text>
        </View>
      ) : (
        <ScrollView horizontal style={styles.fill} contentContainerStyle={{ width: Math.max(total, 1) }} showsHorizontalScrollIndicator>
          <FlatList
            data={body}
            keyExtractor={(_, i) => String(i)}
            style={{ width: total }}
            initialNumToRender={30}
            windowSize={9}
            ListHeaderComponent={<Row cells={head} widths={widths} header bg={colors.bg.sunken} color={colors.text.primary} line={colors.separator} />}
            stickyHeaderIndices={[0]}
            renderItem={({ item, index }) => (
              <Row cells={item} widths={widths} bg={index % 2 ? colors.bg.sunken : colors.bg.canvas} color={colors.text.primary} line={colors.separator} />
            )}
            ListFooterComponent={
              sheet.table.truncated ? (
                <View style={styles.note}>
                  <Text variant="footnote" color="secondary">
                    {shownRows(sheet.table.rows.length)}
                  </Text>
                </View>
              ) : null
            }
          />
        </ScrollView>
      )}
    </View>
  );
}

function Row({ cells, widths, header, bg, color, line }: { cells: string[]; widths: number[]; header?: boolean; bg: string; color: string; line: string }) {
  return (
    <View style={[styles.row, { backgroundColor: bg, borderBottomColor: line }]}>
      {widths.map((w, i) => (
        <View key={i} style={{ width: w, paddingHorizontal: 12, justifyContent: "center" }}>
          <Text variant={header ? "subheadline" : "footnote"} numberOfLines={1} style={[{ color }, header ? styles.head : null]} selectable>
            {cells[i] ?? ""}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tabs: { flexGrow: 0 },
  tabsRow: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  chip: { height: 32, paddingHorizontal: 14, borderRadius: radius.full, alignItems: "center", justifyContent: "center", maxWidth: 220 },
  row: { flexDirection: "row", height: ROW, borderBottomWidth: StyleSheet.hairlineWidth },
  head: { fontWeight: "700" },
  empty: { padding: 24 },
  note: { padding: 16 },
});
