/**
 * What a task did, as the person reads it by default: the one Activity rail (./TaskTimeline.tsx, folded where it is long, ./timeline.ts), under its own
 * big label with the quiet "Full transcript" link on the right. The answer is the head's (./TaskHeader.tsx); a closing message that only says it again
 * is left off the rail. A task at work shows it on the rail: the live step's ring turns. The run's stats (./TaskRecord.tsx) stay under all of it.
 *
 *   Activity                                          Full transcript
 *   ✓ Sylo handed this off · 10:02 AM
 *   ◯ 14 steps · Opened the Raven Bar page             10:03 AM   ›
 *   ◌ Sent to the chat · 10:14 AM
 *
 * Every word of a task is drawn as plain text: nothing in it is a link, a style or an instruction.
 */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";

import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";

import { headOf, type MomentFrom } from "./activity";
import { digestOf, echoes } from "./milestones";
import { TaskTimeline } from "./TaskTimeline";
import type { Task } from "./task";
import { timelineOf } from "./timeline";

const upper = (s: string): string => (s === "" ? s : `${s[0]?.toUpperCase()}${s.slice(1)}`);

const handedOff = (Name: string): string => t`${Name} handed this off`;
const passedOn = (Name: string): string => t`${Name} passed this on`;

/** Whose words a moment is, as its caption says it. `name` is what the person calls their Sylo. */
export function momentLabel(from: MomentFrom, name: string): string {
  switch (from) {
    case "brief":
      return handedOff(upper(name));
    case "sylo":
      return passedOn(upper(name));
    case "you":
      return t`You said`;
    case "back":
      return t`Sent to the chat`;
  }
}

/**
 * The Activity body, under its heading (./TaskBody.tsx draws that, with the link to the transcript). `earlier`: the older steps the server keeps are read
 * a page at a time (`task.more`); its link stands under the handoff, where they would begin. A task that ended and kept nothing of itself says so.
 */
export function TaskActivity({
  task,
  name,
  onOpen,
  earlier,
}: {
  task: Task;
  name: string;
  onOpen?: ((id: string) => void) | undefined;
  earlier?: React.ReactNode;
}) {
  useLanguageUpdates();
  const d = digestOf(task);
  const head = headOf(task);
  const lede = [head.line, head.summary].filter((t): t is string => t !== undefined);
  const echoed = d.result !== undefined && echoes(d.result.text, lede);
  const nodes = timelineOf(task, echoed ? d.result?.text : undefined);
  // older steps the server still holds are one press away, so a page with none of its own is not empty
  const empty = nodes.length === 0 && task.endedAt !== undefined && task.more !== true;
  return (
    <View style={styles.section} testID="task-activity">
      {empty ? (
        <Text variant="callout" color="secondary">
          {t`Nothing more was kept of this one.`}
        </Text>
      ) : (
        <TaskTimeline
          nodes={nodes}
          running={task.live}
          caption={(n) =>
            n.entry.kind === "brief" && n.entry.theirs === true
              ? t`You said`
              : momentLabel(n.entry.kind === "brief" ? "brief" : n.entry.kind === "in" ? n.entry.from : "back", name)
          }
          onOpen={onOpen}
          earlier={earlier}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 14 },
});
