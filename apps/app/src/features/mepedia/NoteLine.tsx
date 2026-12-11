/**
 * NoteLine: one line on a page whose source says nothing of where a line was learned: the line, and when it was noted. Nothing to
 * open and nothing to press (FactRow is the line with its receipt, for a source that has one).
 *
 *   Ana moved to Porto
 *   Oct 3
 */
import { StyleSheet, View } from "react-native";

import { short } from "@/features/things/time";
import { Text } from "@/ui";

import type { PageLine } from "./pages/source";
import { factWords } from "./words";

export function NoteLine({ line, now }: { line: PageLine; now: number }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${factWords(line.text, now)}. ${short(line.at, now)}`}>
      <Text variant="body" selectable>
        {factWords(line.text, now)}
      </Text>
      <Text variant="footnote" color="tertiary" style={styles.when}>
        {short(line.at, now)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 12, gap: 4 },
  when: { fontVariant: ["tabular-nums"] },
});
