/**
 * The card over the composer of a session another program on the computer is writing: where it runs, what to do, and, once it stopped, the one act that carries it
 * on here (./readiness.ts words it): a copy up to its last reply while it runs, nothing to tap once it stopped. The composer under it is read-only while it runs.
 */
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { Button, Text } from "@/ui";
import type { MoveWords } from "./readiness";

/** The sheet a move opens (./readiness.ts `moveWords`): move now, or when the tasks finish; a queued move is cancelled by pressing its line again. */
export interface MoveSheet {
  readonly words: MoveWords;
  readonly queued: boolean;
  readonly onNow: () => void;
  readonly onLater: () => void;
  readonly onCancel: () => void;
}

export function LiveCard({
  title,
  line,
  action,
  or,
  sheet,
  onAction,
}: {
  title: string;
  line: string;
  action?: string | undefined;
  or?: string | undefined;
  sheet?: MoveSheet | undefined;
  onAction: () => void;
}) {
  const { colors, elevation } = useTheme();
  if (sheet) {
    return (
      <View
        style={[styles.sheet, { backgroundColor: colors.bg.surface, boxShadow: elevation.card, borderRadius: radius.card }]}
        accessibilityRole="summary"
        testID="move-sheet"
      >
        <View style={styles.words}>
          <Text variant="subheadline" style={styles.title}>
            {sheet.words.title}
          </Text>
          <Text variant="footnote" color="secondary">
            {sheet.words.line}
          </Text>
        </View>
        <Button label={sheet.words.now} size="card" block onPress={sheet.onNow} />
        <Button label={sheet.words.later} size="card" block variant="soft" disabled={sheet.queued} onPress={sheet.onLater} />
        {sheet.queued ? <Button label={sheet.words.cancel} size="card" block variant="soft" onPress={sheet.onCancel} /> : null}
      </View>
    );
  }
  return (
    <View
      style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card, borderRadius: radius.card }]}
      accessibilityRole="summary"
      testID="live-elsewhere"
    >
      <View style={styles.cardWords}>
        <Text variant="subheadline" style={styles.title}>
          {title}
        </Text>
        <Text variant="footnote" color="secondary">
          {line}
        </Text>
        {or ? (
          <Text variant="footnote" color="secondary">
            {or}
          </Text>
        ) : null}
      </View>
      {action ? <Button label={action} size="card" block={false} onPress={onAction} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // the act hugs its label and never shrinks, so on a row that could not wrap a narrow window took all its room from the words (a word or two a line at 280):
  // the words keep a readable measure, and the act goes under them when the row has less room than that and the act together
  card: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, marginHorizontal: 12, marginBottom: 8, padding: 14 },
  cardWords: { flexGrow: 1, flexShrink: 1, flexBasis: 180, gap: 2 },
  sheet: { gap: 10, marginHorizontal: 12, marginBottom: 8, padding: 14 },
  words: { gap: 2 },
  title: { fontWeight: "600" },
});
