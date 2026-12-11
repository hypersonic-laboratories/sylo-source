/**
 * The details of a task, under its head in one card: what stops it, what comes next, and what it noted for the person. Only the parts the task has: a task
 * with none shows no card at all. What it was asked is the timeline's first row and what it found is the head's, so neither is here. The words are the
 * task's own (./activity.ts `detailsOf`); nothing here is made up. Every word of a task is drawn as plain text.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/updates";
import { SheetCard, Text } from "@/ui";
import { detailsOf } from "./activity";
import type { Task } from "./task";

function Part({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.part}>
      <Text variant="caption.strong" color="tertiary" style={styles.label} accessibilityRole="header">
        {label}
      </Text>
      {children}
    </View>
  );
}

function Bullets({ items }: { items: readonly string[] }) {
  return (
    <View style={styles.bullets} accessibilityRole="list">
      {items.map((line, i) => (
        <View key={`${i}-${line}`} style={styles.bullet}>
          <Text variant="callout" color="tertiary" accessibilityElementsHidden>
            {"•"}
          </Text>
          <Text variant="callout" style={styles.grow}>
            {line}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function TaskDetails({ task }: { task: Task }) {
  useLanguageUpdates();
  const d = detailsOf(task);
  const parts: React.ReactNode[] = [];
  if (d.blockers.length > 0)
    parts.push(
      <Part key="blockers" label={t`Blocked by`}>
        <Bullets items={d.blockers} />
      </Part>,
    );
  if (d.next.length > 0)
    parts.push(
      <Part key="next" label={t`Next steps`}>
        <Bullets items={d.next} />
      </Part>,
    );
  if (d.notes.length > 0)
    parts.push(
      <Part key="notes" label={t`Notes`}>
        <Bullets items={d.notes} />
      </Part>,
    );
  if (parts.length === 0) return null;
  return (
    <SheetCard>
      <View style={styles.card} testID="task-details">
        {parts}
      </View>
    </SheetCard>
  );
}

const styles = StyleSheet.create({
  card: { gap: 14 },
  part: { gap: 4 },
  label: { textTransform: "uppercase", letterSpacing: 0.4 },
  grow: { flex: 1, minWidth: 0 },
  bullets: { gap: 4 },
  bullet: { flexDirection: "row", gap: 8 },
});
