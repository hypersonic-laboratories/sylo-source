/**
 * The dry run of a pack, as the screen: what would come over, what is found but not moved, and what was left out, before a word is sent.
 *
 *   [logo] Ready to move from Muse
 *          Nothing is sent until you tap Bring in.
 *   COMES OVER
 *   ┌ Memory         34 lines about you, from 4 files ┐
 *   │ People         7 pages about the people ...     │
 *   └──────────────────────────────────────────────────┘
 *   FOUND, NOT MOVED YET
 *   ┌ Scheduled tasks and reminders      9 found       ┐
 *   └──────────────────────────────────────────────────┘
 *   Muse couldn’t pack your goals.   Sylo reads all of it.
 *   [ Bring in ]   [ Choose another file ]
 *
 * Counts and fixed words only (./dry-run): nothing a file says is shown here.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";
import { usePlan } from "@/features/settings/sparks";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { AssistantLogo } from "../AssistantLogo";
import type { ImportFrom } from "../assistants";
import { Card, Hairline } from "../imports/parts";
import { type DryRun, type Row, readingLines } from "./dry-run";
import { coverOf } from "./words";

function Rows({ rows }: { rows: readonly Row[] }) {
  useLanguageUpdates();
  return (
    <Card>
      {rows.map((row, i) => {
        const { title, line } = row;
        return (
          <View key={row.kind}>
            {i > 0 ? <Hairline flush /> : null}
            <View style={styles.row} accessible accessibilityLabel={t`${title}. ${line}`}>
              <Text variant="body">{title}</Text>
              <Text variant="footnote" color="secondary">
                {line}
              </Text>
            </View>
          </View>
        );
      })}
    </Card>
  );
}

export function DryRunCard({
  from,
  run,
  canStart,
  note,
  onStart,
  onAnother,
}: {
  from: ImportFrom;
  run: DryRun;
  canStart: boolean;
  /** Under the button, where it is off and there is something to do about it. */
  note?: string;
  onStart: () => void;
  onAnother: () => void;
}) {
  useLanguageUpdates();
  // what the plan makes of the time is said only where the app knows the plan exactly (./words `coverOf`)
  const cover = coverOf(usePlan());
  return (
    <View style={styles.page}>
      <View style={styles.head}>
        <AssistantLogo from={from} size={56} />
        <View style={styles.headWords}>
          <Text variant="headline" accessibilityRole="header" accessibilityLiveRegion="polite">
            {run.canBring ? t`Ready to move from ${from}` : t`Found in your ${from} file`}
          </Text>
          <Text variant="subheadline" color="secondary">
            {run.canBring ? t`Nothing is sent until you tap Bring in.` : t`Nothing here can come over yet.`}
          </Text>
        </View>
      </View>

      {run.comes.length > 0 ? (
        <View style={styles.section}>
          <Text variant="footnote" color="secondary" style={styles.heading} accessibilityRole="header">
            <Trans>COMES OVER</Trans>
          </Text>
          <Rows rows={run.comes} />
        </View>
      ) : null}

      {run.later.length > 0 ? (
        <View style={styles.section}>
          <Text variant="footnote" color="secondary" style={styles.heading} accessibilityRole="header">
            <Trans>FOUND, NOT MOVED YET</Trans>
          </Text>
          <Rows rows={run.later} />
        </View>
      ) : null}

      <View style={styles.notes}>
        {run.notes.map((line) => (
          <Text key={line} variant="footnote" color="secondary">
            {line}
          </Text>
        ))}
        {readingLines(run, cover).map((line) => (
          <Text key={line} variant="footnote" color="secondary">
            {line}
          </Text>
        ))}
      </View>

      <View style={styles.buttons}>
        {run.canBring ? (
          <Button
            label={t`Bring in`}
            disabled={!canStart}
            onPress={onStart}
            accessibilityHint={t`Sends what is listed under Comes over to your Sylo to read`}
          />
        ) : null}
        {run.canBring && note !== undefined ? (
          <Text variant="footnote" color="secondary" style={styles.held} accessibilityLiveRegion="polite">
            {note}
          </Text>
        ) : null}
        <Button variant="ghost" label={t`Choose another file`} haptic="select" onPress={onAnother} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 16 },
  head: { flexDirection: "row", gap: 14, alignItems: "center", paddingHorizontal: 4 },
  headWords: { flex: 1, gap: 2 },
  section: { gap: 6 },
  heading: { paddingHorizontal: 16 },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  notes: { gap: 4, paddingHorizontal: 4 },
  buttons: { gap: 6 },
  held: { paddingHorizontal: 4 },
});
