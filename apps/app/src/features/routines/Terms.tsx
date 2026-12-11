/**
 * Terms: what a routine does, as label and value rows, for the routine card and a routine's detail in Your Sylo. The chat cards' Facts
 * (cards/parts.tsx) with two differences a routine needs: a value may be several lines, each said in full (every part of your data it may
 * read), and a note may sit under a value (the zone its times are in).
 *
 *   When    Weekdays at 07:00
 *           Europe/Lisbon time, this device's zone
 *   Reads   What you've asked it to remember, and this routine's own instructions
 *           Your connected accounts, such as your email
 *
 * Nothing is clipped or folded: these are the words a signature covers. At accessibility sizes a label sits over its value.
 */
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { unbroken } from "@/features/chat/cards/parts";
import { Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";

export type Term = { label: string; lines: readonly string[]; note?: string };

export function Terms({ rows }: { rows: readonly Term[] }) {
  const { colors } = useTheme();
  // a label column breaks short words at large sizes ("Rea / ds"): above 1.35 the label sits over its value, as Facts does
  const stacked = useFontScale() >= 1.35;
  return (
    <View style={[styles.terms, { borderColor: colors.separator }]}>
      {rows.map((row, i) => (
        <View
          key={row.label}
          style={[styles.term, stacked ? styles.stacked : null, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator } : null]}
          accessible
          accessibilityLabel={`${row.label}: ${row.lines.join("; ")}${row.note ? `. ${row.note}` : ""}`}
        >
          <Text variant="footnote" color="tertiary" style={stacked ? null : styles.label}>
            {row.label}
          </Text>
          <View style={stacked ? styles.valueStacked : styles.value}>
            {row.lines.map((line) => (
              <Text key={line} variant="subheadline" lineBreakStrategyIOS="push-out" style={styles.tabular}>
                {unbroken(line, true)}
              </Text>
            ))}
            {row.note ? (
              <Text variant="footnote" color="secondary">
                {row.note}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  terms: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  // a label stands in the middle of its value, however many lines the value takes (a label at the top of a two-line value looked off)
  term: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 },
  stacked: { flexDirection: "column", gap: 2 },
  // wide enough for "Tells you" on one line
  label: { width: 72 },
  // several lines (each part it may read) keep a breath between them, so a wrapped line never reads as the next part
  // paddingEnd: a line never runs to the hairline's end
  value: { flex: 1, minWidth: 0, gap: 6, paddingEnd: 8 },
  // stacked (a column) it is only as tall as its words, never the height its row offers
  valueStacked: { minWidth: 0, gap: 6, paddingEnd: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
});
