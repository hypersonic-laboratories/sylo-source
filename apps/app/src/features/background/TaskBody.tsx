/**
 * A task, up close, opened the way Sylo RS opens one, a browser task's alike. By default what a person needs, in this order: the head (./TaskHeader.tsx
 * `TaskHead`: where it stands, the title, one line of what it is doing now or found, a divider and once it is over a short account of it), what a waiting
 * task asks, a browser task's live view (./BrowserPreview.tsx), one card of its blockers, next steps and notes (./TaskDetails.tsx), and the Activity
 * (./TaskActivity.tsx): one monochrome rail of what Sylo was asked, what was said to it and what it did, folded where it is long (./timeline.ts); what it took
 * (./TaskRecord.tsx) is the quiet line at the very bottom. Sections are divided and labelled. Nothing said to the task is a bubble here, and nothing comes
 * above the head. The advanced view is the whole transcript, a press on "Full transcript" away (./thread.ts): what Sylo asked of it when it started, what
 * the person or Sylo said to it since, each in a bubble with who said it under it, what it wrote back, and between the messages the steps it took, folded
 * into one row each that opens in place. The tasks it started for itself are rows that open their own screen.
 *
 *   [ Completed ]                                Ended 11:34 PM
 *   🍸 Compare Raven Bar and Crybaby
 *   I compared the two bars on a map.                      (what it found; while it works, what it is doing now)
 *   ───────────────
 *   Raven is 0.8 mi from you and open till 2.              (its short account, once it is over)
 *   ╭────────────╮
 *   │  the page  │                                          (a browser task's live view or last page, under the head)
 *   ╰────────────╯
 *   ───────────────────────────────────────
 *   Activity                                       Full transcript
 *   ◌ Sylo handed this off · 9:41 AM
 *   ◯ 14 steps · Opened the Raven Bar page                9:42 AM   ›     (a long task folds; 8 steps or fewer show flat)
 *   ───────────────────────────────────────
 *   12 min · 65 steps · 38M Sparks   Details   (what it took: last, closed until asked)
 *
 *   ───────────────────────────────────────  (the footer, TaskFooter: pinned under the scroll, never part of it)
 *   [ Reply in chat ]  [ Stop ]              (a running task; "Open chat" once it is over; "Take control" for one waiting on your hand in a browser)
 *
 * Pure of the run book: a task (./task.ts) and what its buttons do come in, so the same body is the Tasks tab's, the sheet's and the Journal's.
 * Every word of a task is drawn as plain text: nothing in it is a link, a style or an instruction.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, typeScale, useTheme } from "@/design";
import { PlainBubble } from "@/features/chat/PlainBubble";
import { stamp } from "@/features/things/time";
import { StepMark } from "@/fx";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Text, TIMELINE_MARK, TimelineRow } from "@/ui";
import { rowWords } from "./activity";
import { type FooterAct, footerActs, type TaskActs } from "./footer";
import { headLiveWords } from "./milestones";
import { keptLine } from "./record";
import { TaskActivity } from "./TaskActivity";
import { TaskDetails } from "./TaskDetails";
import { TaskHead } from "./TaskHeader";
import { TaskRecord } from "./TaskRecord";
import { groupWords, type Task, type TaskStep } from "./task";
import { inCaption, inLabel, stepCount, type ThreadEntry, threadOf } from "./thread";

export type { TaskActs } from "./footer";

const NEXT: SymbolViewProps["name"] = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" };
const DOWN: SymbolViewProps["name"] = { ios: "chevron.down", android: "keyboard_arrow_down", web: "keyboard_arrow_down" };

/**
 * The task card's body, in the app's one sheet (@/ui/DetailSheet).
 * `onOpen`: what a press on a helper's row (or on "Helping with …") does with that task's id; without it those rows are plain text.
 * `browser`: the task's live browser, under what it asks, for a task waiting on the person's hand in a browser.
 * `transcript`: the advanced view is open to begin with (a link that asks for it; a test).
 */
export function TaskBody({
  task,
  now,
  onOpen,
  more,
  browser,
  transcript = false,
}: {
  task: Task;
  now: number;
  onOpen?: (id: string) => void;
  /** The server keeps steps older than the ones held (`task.more`): reading the next page of them, and asking for it. */
  more?: { readonly loading: boolean; readonly load: () => void } | undefined;
  browser?: React.ReactNode;
  transcript?: boolean;
}) {
  useLanguageUpdates();
  const name = useAgentName();
  // a running task's line under the title is its real work, not a sum
  const shown = task.status === "running" ? { ...task, now: headLiveWords(task, task.now) } : task;
  const [full, setFull] = useState(transcript);
  if (full) {
    const entries = threadOf(task);
    return (
      <View style={styles.body}>
        <TaskHead task={task} now={now} onOpen={onOpen} />
        <Answer task={task} />
        {browser}
        <TaskKept task={task} />
        <Divider />
        <SectionHead title={t`Full transcript`} action={t`Back to the activity`} onAction={() => setFull(false)} testID="task-timeline-link" />
        <Thread task={task} entries={entries} onOpen={onOpen} more={more} />
        <Divider />
        <TaskRecord task={task} />
      </View>
    );
  }
  const older = task.more === true && more !== undefined ? <Earlier more={more} /> : null;
  return (
    <View style={styles.body}>
      <TaskHead task={shown} now={now} onOpen={onOpen} />
      <Answer task={task} />
      {browser}
      <TaskDetails task={task} />
      <TaskKept task={task} />
      <Divider />
      <SectionHead title={t`Activity`} action={t`Full transcript`} onAction={() => setFull(true)} testID="task-transcript-link" />
      <TaskActivity task={task} name={name} onOpen={onOpen} earlier={older} />
      <Divider />
      <TaskRecord task={task} />
    </View>
  );
}

/** The hairline between two sections of the sheet. */
function Divider() {
  const { colors } = useTheme();
  return <View style={[styles.divider, { backgroundColor: colors.separator }]} />;
}

/** A section's heading, with the one quiet act that goes with it on the right. */
function SectionHead({ title, action, onAction, testID }: { title: string; action: string; onAction: () => void; testID: string }) {
  return (
    <View style={styles.sectionHead}>
      <Text variant="title.card" accessibilityRole="header" style={styles.grow}>
        {title}
      </Text>
      <PressableScale onPress={onAction} accessibilityRole="button" pressScale="press" containerStyle={styles.sectionAct} testID={testID}>
        <Text variant="subheadline" color="link">
          {action}
        </Text>
      </PressableScale>
    </View>
  );
}

/** What a waiting task asks, in its own words, over a tinted box: it is answered in the chat (the footer's button), where the person already looks. */
function Answer({ task }: { task: Task }) {
  const { colors } = useTheme();
  if (task.question === undefined) return null;
  return (
    <View style={[styles.ask, { backgroundColor: colors.accent.subtle }]}>
      <Text variant="callout" style={{ color: colors.accent.text }}>
        {task.question}
      </Text>
    </View>
  );
}

/**
 * The thread (./thread.ts): the brief and what was said to the task on the right, in the bubbles of the person's own messages, with whose words they
 * are and when under them; what the task wrote on the left, in Sylo's faint bubble; its steps folded between them; the tasks it started as rows.
 */
export function Thread({
  task,
  entries,
  onOpen,
  more,
}: {
  task: Task;
  entries: readonly ThreadEntry[];
  onOpen?: ((id: string) => void) | undefined;
  more?: { readonly loading: boolean; readonly load: () => void } | undefined;
}) {
  const name = useAgentName();
  const older = task.more === true && more !== undefined ? <Earlier more={more} /> : null;
  // the older steps come between the brief, which began it, and what was done first
  const afterBrief = entries[0]?.kind === "brief" ? 1 : 0;
  const empty = entries.length === 0 && task.endedAt !== undefined;
  return (
    <View style={styles.thread} testID="task-thread">
      <Text variant="footnote" color="tertiary">
        {task.chat ? inChat(task.chat.name, stamp(task.startedAt)) : startedAt(stamp(task.startedAt))}
      </Text>
      {entries.slice(0, afterBrief).map((entry) => (
        <Entry key={entry.id} entry={entry} name={name} onOpen={onOpen} />
      ))}
      {older}
      {entries.slice(afterBrief).map((entry) => (
        <Entry key={entry.id} entry={entry} name={name} onOpen={onOpen} />
      ))}
      {empty ? (
        <Text variant="callout" color="secondary">
          <Trans>Nothing more was kept of this one.</Trans>
        </Text>
      ) : null}
    </View>
  );
}

function Entry({ entry, name, onOpen }: { entry: ThreadEntry; name: string; onOpen: ((id: string) => void) | undefined }) {
  switch (entry.kind) {
    case "brief":
    case "in":
      return <Sent entry={entry} name={name} />;
    case "said":
      return <Said text={entry.text} at={entry.at} />;
    case "work":
      return <Work steps={entry.steps} />;
    case "helper":
      return <Helper group={entry.group} onOpen={onOpen} />;
  }
}

function Earlier({ more }: { more: { readonly loading: boolean; readonly load: () => void } }) {
  return (
    <PressableScale
      onPress={more.load}
      accessibilityRole="button"
      accessibilityState={{ busy: more.loading }}
      pressScale="press"
      containerStyle={styles.link}
      testID="task-earlier"
    >
      <Text variant="subheadline" color="link">
        {more.loading ? t`Loading earlier steps` : t`Show earlier steps`}
      </Text>
    </PressableScale>
  );
}

/** Words that went in to the task, in the bubble of a message sent: Sylo's brief and what it passed on, or the person's own steer, with whose they are under it. */
function Sent({ entry, name }: { entry: Extract<ThreadEntry, { kind: "brief" | "in" }>; name: string }) {
  const when = stamp(entry.at);
  return (
    <View
      style={styles.sent}
      accessible
      accessibilityRole="text"
      accessibilityLabel={inLabel(entry, name, when)}
      testID={entry.kind === "brief" ? "task-brief" : "task-message"}
    >
      <PlainBubble side="me" text={entry.text} />
      <Text variant="footnote" color="tertiary" style={styles.tabular}>
        {inCaption(entry, name, when)}
      </Text>
    </View>
  );
}

/** What the task wrote back, in Sylo's faint bubble, with when under it. */
function Said({ text, at }: { text: string; at: number }) {
  const when = stamp(at);
  return (
    <View style={styles.said} accessible accessibilityRole="text" accessibilityLabel={`${text}. ${when}`} testID="task-said">
      <PlainBubble side="them" text={text} />
      <Text variant="footnote" color="tertiary" style={styles.tabular}>
        {when}
      </Text>
    </View>
  );
}

/**
 * The steps taken between two messages, folded into one row: how many, and the one it is on or ended on. Pressed, the steps open in place as a
 * timeline, each with its second line and its time.
 */
function Work({ steps }: { steps: readonly TaskStep[] }) {
  useLanguageUpdates();
  const [open, setOpen] = useState(false);
  const { colors } = useTheme();
  const mark = steps.findLast((s) => s.state === "running") ?? steps.at(-1);
  const count = stepCount(steps);
  const last = mark === undefined ? "" : rowWords(mark);
  return (
    <View style={styles.work} testID="task-work">
      <PressableScale
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${count}. ${last}`}
        accessibilityHint={open ? t`Hides the steps` : t`Shows the steps`}
        pressScale="press"
        containerStyle={styles.workHit}
      >
        <View style={styles.workHead}>
          {mark === undefined ? null : <StepMark state={mark.state} size={TIMELINE_MARK} />}
          <Text variant="subheadline" color="secondary" numberOfLines={1} style={styles.workText}>
            {`${count} · ${last}`}
          </Text>
          <SymbolView name={open ? DOWN : NEXT} size={13} weight="semibold" tintColor={colors.text.tertiary} />
        </View>
      </PressableScale>
      {open ? (
        <View accessibilityRole="list" testID="task-timeline" style={styles.timeline}>
          {steps.map((s, i) => (
            <Rung key={s.id} state={s.state} last={i === steps.length - 1}>
              <StepWords step={s} />
            </Rung>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** One row of the rail (@/ui/Timeline): a step's mark (working, done, didn't work, stopped). */
function Rung({ state, last, children }: { state: TaskStep["state"]; last: boolean; children: React.ReactNode }) {
  return (
    <TimelineRow mark={<StepMark state={state} size={TIMELINE_MARK} />} lineHeight={typeScale.subheadline.lineHeight} last={last}>
      {children}
    </TimelineRow>
  );
}

const inChat = (chat: string, when: string): string => t`In ${chat} · started ${when}`;
const startedAt = (when: string): string => t`Started ${when}`;
const opensSteps = (title: string, words: string): string => t`${title}. ${words}. Opens its steps`;

function stepWords(step: TaskStep): string {
  return step.state === "done" ? t`Done` : step.state === "failed" ? t`Didn’t work` : step.state === "declined" ? t`Stopped` : t`Working`;
}

function StepWords({ step }: { step: TaskStep }) {
  const trouble = step.state === "failed" ? t`Didn’t work` : step.state === "declined" ? t`Stopped` : null;
  // the words the record kept, less a leading "I": the one way a step is said, here as on the timeline
  const words = rowWords(step);
  return (
    <View
      style={styles.words}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${stepWords(step)}. ${words}. ${step.detail === undefined ? "" : `${step.detail}. `}${stamp(step.at)}`}
    >
      <Text
        variant="subheadline"
        wholeWords
        color={step.state === "failed" ? "danger" : step.state === "running" ? "primary" : "secondary"}
        style={step.state === "running" ? styles.now : undefined}
      >
        {words}
      </Text>
      {step.detail === undefined ? null : (
        <Text variant="footnote" wholeWords color="tertiary" testID="task-step-detail">
          {step.detail}
        </Text>
      )}
      <Text variant="footnote" color="tertiary" style={styles.tabular}>
        {trouble ? `${trouble} · ${stamp(step.at)}` : stamp(step.at)}
      </Text>
    </View>
  );
}

/** A task this one started for itself: a row with its title and how it stands; a press opens that task's own thread. */
function Helper({ group, onOpen }: { group: Task; onOpen: ((id: string) => void) | undefined }) {
  const { colors } = useTheme();
  const row = (
    <View style={styles.groupHead}>
      <View style={styles.words}>
        <Text variant="subheadline" wholeWords>
          {`${group.emoji} ${group.title}`}
        </Text>
        <Text variant="footnote" color="tertiary">
          {groupWords(group)}
        </Text>
      </View>
      {onOpen ? <SymbolView name={NEXT} size={14} weight="semibold" tintColor={colors.text.tertiary} style={styles.chevron} /> : null}
    </View>
  );
  return onOpen ? (
    <PressableScale
      onPress={() => onOpen(group.id)}
      accessibilityRole="button"
      accessibilityLabel={opensSteps(group.title, groupWords(group).replace(" · ", ", "))}
      pressScale="press"
      containerStyle={styles.groupHit}
      testID="task-group"
    >
      {row}
    </PressableScale>
  ) : (
    <View testID="task-group">{row}</View>
  );
}

/**
 * What the person can do with the task: the sheet's pinned foot (DetailSheet's `foot`), so the steps scroll above it and the buttons are in reach
 * however many there are. Full-height pills (50 pt), side by side, wrapping at big text.
 */
export function TaskFooter({ task, acts }: { task: Task; acts: TaskActs }) {
  useLanguageUpdates();
  const foot = footerActs(task, acts);
  if (foot.acts.length === 0 && foot.note === null) return null;
  const doing: Record<FooterAct["key"], (() => void) | undefined> = { takeover: acts.takeover, reply: acts.reply, open: acts.open, stop: acts.stop };
  return (
    <View testID="task-footer" style={styles.footer}>
      {foot.acts.length > 0 ? (
        <View style={styles.buttonRow}>
          {foot.acts.map((a) => (
            <View key={a.key} style={a.key === "stop" ? styles.stopCell : styles.buttonCell}>
              <Button
                variant={a.variant}
                label={a.label}
                dimmed={a.dimmed}
                onPress={a.dimmed ? undefined : doing[a.key]}
                testID={a.testID}
                {...(a.key === "takeover" ? { accessibilityHint: t`Opens the live browser so you can do the next step yourself` } : null)}
              />
            </View>
          ))}
        </View>
      ) : null}
      {foot.note ? (
        <Text variant="footnote" color="tertiary">
          {foot.note}
        </Text>
      ) : null}
    </View>
  );
}

/** The quiet line for the files a task kept ("Kept 3 files, 12 MB"); nothing when it kept none. */
export function TaskKept({ task }: { task: Task }) {
  const line = keptLine(task);
  return line === undefined ? null : (
    <Text variant="footnote" color="tertiary" style={styles.tabular} testID="task-kept">
      {line}
    </Text>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
  grow: { flex: 1, minWidth: 0 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 6 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  sectionAct: { minHeight: 44, justifyContent: "center", alignItems: "flex-end" },
  tabular: { fontVariant: ["tabular-nums"] },
  ask: { borderRadius: radius.row, padding: 14, gap: 12, borderCurve: "continuous" },
  thread: { gap: 12 },
  link: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  words: { flex: 1, gap: 2 },
  now: { fontWeight: "600" },
  groupHit: { alignSelf: "stretch", minHeight: 44 },
  groupHead: { flexDirection: "row", alignItems: "flex-start", gap: 8, minHeight: 44 },
  chevron: { marginTop: 4 },
  sent: { alignItems: "flex-end", gap: 3 },
  said: { alignItems: "flex-start", gap: 3 },
  work: { gap: 6 },
  workHit: { alignSelf: "stretch", minHeight: 44, justifyContent: "center" },
  workHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  workText: { flex: 1 },
  timeline: { paddingStart: 4 },
  footer: { gap: 8 },
  buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  // the act has the room its words need with the face's own padding on a 390 pt screen; Stop beside it takes what is left
  // narrow enough that the two share one row on a 360 dp phone (the sheet's foot there was a quarter of the screen with Stop on a row of its own)
  buttonCell: { flexGrow: 2, flexBasis: 140 },
  stopCell: { flexGrow: 1, flexBasis: 84 },
});
