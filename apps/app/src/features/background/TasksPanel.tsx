/**
 * The Background tasks sheet: what your Sylo has going for THIS chat, opened from the icon in Chat's header. The app's shared sheet
 * (@/ui/DetailSheet): a bottom sheet with a grabber on the phone, a card on a wide window.
 *
 *   list     "Running" (the one that waits on you first) and "Done today": each is the Tasks tab's own row (features/things/TaskRow.tsx), with its emoji,
 *            its line, its progress and its "..." menu, so a task looks and acts the same here as there
 *   one      a press opens the task detail (./task.ts, ./TaskDetail.tsx), the one screen every task opens
 *
 * A question a task asks and a result it brings back stay in the chat, where the person already looks; the task detail is the way to watch, reply and stop.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { duration, ms } from "@/design";
import type { ThingsSource } from "@/features/things/shape";
import { TaskRow } from "@/features/things/TaskRow";
import type { Thing } from "@/features/things/types";
import { useLanguageUpdates } from "@/i18n/updates";
import { DetailSheet, Text } from "@/ui";
import type { SheetThings } from "./sheet-things";
import { taskHref } from "./task";

export type TasksPanelProps = {
  /** This chat's tasks (./sheet-things.ts). */
  tasks: SheetThings;
  /** What a row's "..." offers and does: the Tasks tab's own source. */
  source: ThingsSource;
  onClose: () => void;
  /** Now, for the rows' small print. */
  now: number;
};

export function TasksPanel({ tasks, source, onClose, now }: TasksPanelProps) {
  useLanguageUpdates();
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // opened from the chat with its keyboard up: the keyboard goes as the sheet comes, so the sheet never stands in what room it left
  useEffect(() => {
    Keyboard.dismiss();
  }, []);
  // the sheet fades (one beat), then it is let go
  const close = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(() => {
      onClose();
      if (then) requestAnimationFrame(then);
    }, ms(duration.quick));
  };
  // a press on a task opens the task detail, the one screen every task opens; the sheet makes way for it first
  const open = (thing: Thing) => close(() => router.push(taskHref(thing.id)));
  const none = tasks.running.length === 0 && tasks.doneToday.length === 0;
  return (
    <DetailSheet
      label={t`Background tasks`}
      docks
      avoidKeyboard={false}
      leaving={leaving}
      onDismiss={() => close()}
      header={
        <View>
          <Text variant="title.3" accessibilityRole="header">
            <Trans>Background tasks</Trans>
          </Text>
          <Text variant="subheadline" color="tertiary" style={styles.sub}>
            {none ? t`Nothing in the background right now` : t`What I’m working on in this chat`}
          </Text>
        </View>
      }
    >
      <TaskList tasks={tasks} source={source} now={now} onOpen={open} />
    </DetailSheet>
  );
}

export function TaskList({ tasks, source, now, onOpen }: { tasks: SheetThings; source: ThingsSource; now: number; onOpen: (thing: Thing) => void }) {
  useLanguageUpdates();
  const none = tasks.running.length === 0 && tasks.doneToday.length === 0;
  if (none) {
    return (
      <View style={styles.empty}>
        <Text variant="body" color="secondary" align="center">
          <Trans>When I take something on for you, it shows up here, with what it is doing and how long it has been at it.</Trans>
        </Text>
      </View>
    );
  }
  return (
    <View>
      <Group title={t`RUNNING`} things={tasks.running} source={source} now={now} onOpen={onOpen} />
      <Group title={t`DONE TODAY`} things={tasks.doneToday} source={source} now={now} onOpen={onOpen} />
    </View>
  );
}

function Group({
  title,
  things,
  source,
  now,
  onOpen,
}: {
  title: string;
  things: readonly Thing[];
  source: ThingsSource;
  now: number;
  onOpen: (thing: Thing) => void;
}) {
  if (things.length === 0) return null;
  return (
    <>
      <Text variant="footnote" color="tertiary" accessibilityRole="header" style={styles.group}>
        {title} · {things.length}
      </Text>
      {things.map((thing) => (
        <TaskRow key={thing.id} thing={thing} now={now} source={source} onOpen={() => onOpen(thing)} plain />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  sub: { marginTop: 2 },
  empty: { alignItems: "center", justifyContent: "center", paddingHorizontal: 12, paddingBottom: 12, minHeight: 140 },
  group: { marginTop: 4, marginBottom: 6, marginStart: 4, letterSpacing: 0.5 },
});
