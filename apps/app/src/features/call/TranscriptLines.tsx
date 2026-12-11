/**
 * The transcript's lines, one look for every place a call is read: a time, who said it, and what; your own notes with a rule of your blue
 * down their side and "not heard on the call"; a recording gap as a quiet line. The rows only: the live call lays them on its panel and a
 * kept call's detail in a group, and a row is a button where there is a recording to play from it.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { clock } from "./model";
import type { TranscriptRow } from "./transcript-rows";

export function TranscriptLines({
  rows,
  litId,
  quiet,
  onPressRow,
}: {
  rows: readonly TranscriptRow[];
  /** The line playing, lit. */
  litId?: number | undefined;
  /** Older lines drawn quieter while the call is live. */
  quiet?: ((row: TranscriptRow, index: number) => boolean) | undefined;
  /** Plays from a line; without it the rows are plain text. */
  onPressRow?: ((row: TranscriptRow) => void) | undefined;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <>
      {rows.map((row, index) => {
        if (row.kind === "gap") {
          return (
            <View key={row.id} style={styles.gap}>
              <Text variant="footnote" color="tertiary" align="center">
                {row.text}
              </Text>
            </View>
          );
        }
        const on = litId === row.id;
        const press = onPressRow === undefined ? undefined : () => onPressRow(row);
        return (
          <PressableScale
            key={row.id}
            onPress={press}
            disabled={press === undefined}
            pressScale="pressLarge"
            accessible={!row.live}
            accessibilityRole={press === undefined ? "text" : "button"}
            accessibilityLabel={row.label}
            accessibilityHint={press === undefined ? undefined : t`Plays from here`}
            accessibilityState={{ selected: on }}
            style={[
              styles.line,
              row.note && { backgroundColor: colors.bg.sunken },
              on && { backgroundColor: colors.accent.subtle },
              quiet?.(row, index) && styles.quiet,
            ]}
          >
            <Text variant="footnote" color="tertiary" style={styles.time}>
              {clock(row.at)}
            </Text>
            <View style={styles.words}>
              <Text variant="footnote" color={row.accent ? "accent" : "secondary"}>
                {row.note ? t`${{ who: row.who }} · not heard on the call` : row.who}
              </Text>
              <Text
                variant="body"
                style={[on ? { color: colors.accent.text } : undefined, row.kind === "filler" || row.kind === "press" ? styles.italic : undefined]}
              >
                {row.text}
              </Text>
            </View>
          </PressableScale>
        );
      })}
    </>
  );
}

// your private note reads as yours on a soft tinted band (and its "not heard on the call" line), never a bar down its side (owner: no side markers)
const styles = StyleSheet.create({
  gap: { paddingHorizontal: 16, paddingVertical: 10 },
  line: { flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  quiet: { opacity: 0.62 },
  time: { width: 36, paddingTop: 1, fontVariant: ["tabular-nums"] },
  words: { flex: 1, minWidth: 0, gap: 2 },
  italic: { fontStyle: "italic" },
});
