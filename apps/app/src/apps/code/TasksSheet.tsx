/**
 * A session's background tasks, in Remote's header and the sheet it opens: the main chat's own Background tasks circle (features/background/TasksCircle) with the
 * count of the tasks running, and the shared sheet (@/ui/DetailSheet: a bottom sheet on a phone, the side panel on a wide window) holding only those tasks, as the
 * Sylo desktop app lists them. The host names the tasks from the program's own records (client protocol, rule 844); a press on one reads its own lines:
 *
 *   ┌ Background tasks  (5) ───────────────┐
 *   │ ⌄ Running                          2 │
 *   │ ◔ Audit the device host spec …       │   Sonnet 5.5 · 14m 17s · 477.6k tokens · 192 tool uses     ● Running  ›
 *   │ ▣ pnpm dev --port 4310               │   Command · 3m 23s                                         ● Running  ›
 *   │ › Finished                         1 │
 *   └──────────────────────────────────────┘
 *
 *   a task     its title, a line of what it is and has cost and when it started and ended, then its transcript as the chat's own (./TaskTranscript.tsx): what
 *              was said to it (its brief) in your bubble, its words in the bubbles on the other side, each run of its calls one folded row between them; scroll up
 *              to read more, no button
 *   a command  what it has printed so far, as the lines the host sent
 *
 * Every word of a task is the program's, so it is drawn as the thread's words are: plain, in an untrusted scope, links asking before they open.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { memo, type RefObject, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { create } from "zustand";
import { layout, useTheme } from "@/design";
import { TasksCircle } from "@/features/background/TasksCircle";
import { useLanguageUpdates } from "@/i18n/updates";
import { DetailSheet, PressableScale, SHEET_BELOW, Text } from "@/ui";
import { useDocking } from "@/ui/side-panel/context";
import { detailPlace } from "@/ui/side-panel/geometry";
import { useSidePanel } from "@/ui/side-panel/use-side-panel";
import { sessionList, useSession } from "./data/sessions";
import type { Session } from "./model";
import { tasksPane, useTasksPane } from "./panel-dock";
import { SheetBody, sheetBodyHeight } from "./SheetBody";
import type { CodeTask } from "./source";
import { useCode } from "./store";
import { TaskTranscript } from "./TaskTranscript";
import { factsLine, groupsOf, isRunning, NO_STEADY, outputOf, pillOf, type Steady, stateWords, steadyOf, timesOf } from "./tasks";
import { primeTask, useTaskLines } from "./useTaskLines";

/** Which of the two groups are unfolded. */
interface Shown {
  running: boolean;
  finished: boolean;
}

const NO_TASKS: readonly CodeTask[] = [];

/**
 * The finished tasks the person cleared from a session's list (Clear finished), on this device for as long as the app is open. A running task is never hidden: a
 * task cleared and running again shows again. The computer keeps every task; clearing only tidies the list.
 */
const useCleared = create<{ readonly by: Readonly<Record<string, ReadonlySet<string> | undefined>> }>(() => ({ by: {} }));

export function clearFinished(sessionKey: string, tasks: readonly CodeTask[]): void {
  const done = tasks.filter((x) => !isRunning(x)).map((x) => x.id);
  if (done.length === 0) return;
  useCleared.setState((s) => ({ by: { ...s.by, [sessionKey]: new Set([...(s.by[sessionKey] ?? []), ...done]) } }));
}

/** A session's tasks less the finished ones the person cleared. */
export function withoutCleared(tasks: readonly CodeTask[], cleared: ReadonlySet<string> | undefined): readonly CodeTask[] {
  if (cleared === undefined || cleared.size === 0) return tasks;
  return tasks.filter((x) => isRunning(x) || !cleared.has(x.id));
}

/** A session's tasks as the pane shows them (./TasksPane.web.tsx): the screen's read, less the finished ones the person cleared. */
export function usePaneTasks(sessionKey: string, named: readonly CodeTask[]): readonly CodeTask[] {
  const cleared = useCleared((s) => s.by[sessionKey]);
  return useMemo(() => withoutCleared(named, cleared), [named, cleared]);
}

/**
 * Background tasks as a pane of the session's right-hand panel on a wide window (./PanelDock.web.tsx; its head is ./TasksPane.web.tsx): the list, or the page of
 * the task picked, with no sheet of its own. The list and its groups are the sheet's; what is picked and unfolded is the pane's (./panel-dock.ts).
 */
export function TasksPaneBody({ sessionKey, tasks }: { sessionKey: string; tasks: readonly CodeTask[] }) {
  useLanguageUpdates();
  const picked = useTasksPane((s) => s.picked);
  const chosen = useTasksPane((s) => s.shown);
  const task = picked === undefined ? undefined : tasks.find((x) => x.id === picked);
  const { running, finished } = groupsOf(tasks);
  const now = useNow(running.length > 0);
  const shown = chosen ?? { running: true, finished: running.length === 0 };
  // a task is picked by a press: what the device kept of it goes to memory now, so its page draws from memory alone (./useTaskLines.ts `primeTask`)
  const onPick = (id: string | undefined) => {
    if (id !== undefined)
      primeTask(
        sessionList().find((x) => x.key === sessionKey),
        id,
      );
    tasksPane.pick(id);
  };
  if (task) {
    return (
      <View style={styles.paneFill}>
        <View style={styles.paneStatus}>
          <StatusLine task={task} now={now} />
        </View>
        <TaskPage sessionKey={sessionKey} task={task} />
      </View>
    );
  }
  return (
    <ScrollView style={styles.paneFill} contentContainerStyle={styles.paneList}>
      {tasks.length === 0 ? (
        <View style={styles.empty}>
          <Text variant="subheadline" align="center">
            {t`No background tasks yet`}
          </Text>
          <Text variant="footnote" color="tertiary" align="center">
            {t`When this session hands work to a subagent, you can follow it here.`}
          </Text>
        </View>
      ) : null}
      <Group
        id="running"
        title={t`Running`}
        tasks={running}
        now={now}
        open={shown.running}
        onToggle={() => tasksPane.show({ ...shown, running: !shown.running })}
        onPick={onPick}
      />
      <Group
        id="finished"
        title={t`Finished`}
        tasks={finished}
        now={now}
        open={shown.finished}
        onToggle={() => tasksPane.show({ ...shown, finished: !shown.finished })}
        onPick={onPick}
      />
    </ScrollView>
  );
}

/** The circle for a session's header: the main chat's own Background tasks circle, always there (at rest while the host has named no task of the session, as in the chat). */
export const SessionTasks = memo(function SessionTasks({
  sessionKey,
  menu,
  tasks: named,
  onOpen,
}: {
  sessionKey: string;
  /** Opened from outside (the session's menu, a wide window's session rail): `pick` is the task to open it on. The header holds no circle then. */
  menu?: { readonly open: boolean; readonly onClose: () => void; readonly pick?: string | undefined };
  /** The tasks the screen has read (./useSessionTasks.ts); absent: what the store's last read of the session named. */
  tasks?: readonly CodeTask[];
  /** The sheet opened or shut, so the screen can read quickly while it is open. */
  onOpen?: (open: boolean) => void;
}) {
  useLanguageUpdates();
  const stored = useCode((s) => s.threads[sessionKey]?.tasks);
  const cleared = useCleared((s) => s.by[sessionKey]);
  const tasks = useMemo(() => withoutCleared(named ?? stored ?? NO_TASKS, cleared), [named, stored, cleared]);
  const steady = useSteadyTally(sessionKey, tasks);
  const [own, setOpen] = useState(false);
  // opened from the session's menu (`menu`: the header holds no circle) or by the circle where none is given
  const open = menu ? menu.open : own;
  useEffect(() => onOpen?.(open), [open, onOpen]);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  // which groups are unfolded lives here, so it stays while a task is opened and shut and the panel is drawn again
  const [shown, setShown] = useState<Shown | undefined>(undefined);
  // the sheet is for the session on screen: another session opens it shut
  useEffect(() => {
    setOpen(false);
    setPicked(undefined);
    setShown(undefined);
  }, [sessionKey]);
  const close = () => {
    setOpen(false);
    setPicked(undefined);
    setShown(undefined);
    menu?.onClose();
  };
  // a task is picked by a press: what the device kept of it goes to memory now, so its page draws from memory alone (./useTaskLines.ts `primeTask`)
  const pick = (id: string | undefined) => {
    if (id !== undefined)
      primeTask(
        sessionList().find((x) => x.key === sessionKey),
        id,
      );
    setPicked(id);
  };
  // opened on a task (a row of the session rail): that task's page, at once
  const asked = menu?.open === true ? menu.pick : undefined;
  useEffect(() => {
    if (asked !== undefined) pick(asked);
  }, [asked, menu?.open]);
  return (
    <>
      {/* while the panel is open its ✕ closes it: the circle steps aside */}
      {menu || open ? null : <TasksCircle tally={steady.tally} onPress={() => setOpen(true)} hint={t`What is running in the background in this session`} />}
      {open ? <TasksPanel sessionKey={sessionKey} tasks={tasks} picked={picked} onPick={pick} shown={shown} onShown={setShown} onClose={close} /> : null}
    </>
  );
});

/**
 * The circle's tally, held steady (./tasks.ts `steadyOf`): the host flips a teammate task running and finished on each turn, and a read may name none, so the
 * circle counts a task as running until STEADY_MS after the last read that said it was, and draws again when that runs out. The memory is the session's.
 */
function useSteadyTally(sessionKey: string, tasks: readonly CodeTask[] | undefined) {
  const memory = useRef<{ key: string; steady: Steady }>({ key: sessionKey, steady: NO_STEADY });
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const now = Date.now();
  if (memory.current.key !== sessionKey) memory.current = { key: sessionKey, steady: NO_STEADY };
  const got = steadyOf(memory.current.steady, tasks ?? [], now);
  memory.current.steady = got.next;
  const { expiresAt } = got;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(redraw, Math.max(0, expiresAt - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return got;
}

/** The clock the running tasks' durations read, one tick a second while any task goes. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const CHEVRON_RIGHT = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" } as const;
const CHEVRON_DOWN = { ios: "chevron.down", android: "keyboard_arrow_down", web: "keyboard_arrow_down" } as const;
const CHEVRON_LEFT = { ios: "chevron.left", android: "chevron_left", web: "chevron_left" } as const;
const TRASH = { ios: "trash", android: "delete", web: "delete" } as const;
const EXPAND = { ios: "arrow.up.left.and.arrow.down.right", android: "open_in_full", web: "open_in_full" } as const;
const COLLAPSE = { ios: "arrow.down.right.and.arrow.up.left", android: "close_fullscreen", web: "close_fullscreen" } as const;

/** One of the panel's acts beside its close: a glyph with its words as label and tooltip. */
function PanelAct({ symbol, label, onPress, testID }: { symbol: SymbolViewProps["name"]; label: string; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      {...({ title: label } as object)}
      hitSlop={6}
      testID={testID}
      style={styles.act}
    >
      <SymbolView name={symbol} size={17} tintColor={colors.text.secondary} />
    </PressableScale>
  );
}

function TasksPanel({
  sessionKey,
  tasks,
  picked,
  onPick,
  shown: chosen,
  onShown,
  onClose,
}: {
  sessionKey: string;
  tasks: readonly CodeTask[];
  picked: string | undefined;
  onPick: (id: string | undefined) => void;
  shown: Shown | undefined;
  onShown: (next: Shown) => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const task = picked === undefined ? undefined : tasks.find((t) => t.id === picked);
  // On a phone app (Android: the only place the list makes its rows after its first commit; iOS and the web are as they were) the page of a task is drawn out of sight while the list stays on screen, and takes the list's place once its rows are drawn (`held`): the page's header over a
  // body that is not drawn yet was 2 to 4 frames of an empty panel (a running task's page, emulator, filmed), because the list under it makes its rows after its first commit.
  const [drawn, setDrawn] = useState<string | undefined>(undefined);
  const heldTask = Platform.OS === "android" && task?.kind === "agent" && drawn !== task.id ? task : undefined;
  const taskId = task?.id;
  const onDrawn = useCallback(() => setDrawn(taskId), [taskId]);
  useEffect(() => {
    if (picked === undefined) setDrawn(undefined);
  }, [picked]);
  const { running, finished } = groupsOf(tasks);
  const now = useNow(running.length > 0);
  // the running tasks are shown and the finished ones are behind their heading, unless nothing is running; the person's choice stays while a task is open and shut
  const shown = chosen ?? { running: true, finished: running.length === 0 };
  const { width } = useWindowDimensions();
  const place = detailPlace({
    web: Platform.OS === "web",
    docks: true,
    docking: useDocking(),
    windowW: width,
    pageW: useSidePanel().pageW,
    sheetBelow: SHEET_BELOW,
  });
  const phone = place !== "panel";
  const { height: windowH } = useWindowDimensions();
  // the panel fills the page while the person has it expanded, and comes back to its width
  const [expanded, setExpanded] = useState(false);
  const aside = phone ? undefined : (
    <View style={styles.aside}>
      {finished.length > 0 ? (
        <PanelAct symbol={TRASH} label={t`Clear finished tasks`} onPress={() => clearFinished(sessionKey, tasks)} testID="code-tasks-clear" />
      ) : null}
      <PanelAct
        symbol={expanded ? COLLAPSE : EXPAND}
        label={expanded ? t`Back to the side` : t`Expand`}
        onPress={() => setExpanded((v) => !v)}
        testID="code-tasks-expand"
      />
    </View>
  );
  const held = phone ? heldTask : undefined;
  // what the header shows: the task once its page is drawn (a phone), the list's own until then
  const page = held === undefined ? task : undefined;
  const groups = (
    <View style={styles.groups}>
      {tasks.length === 0 ? (
        <View style={styles.empty}>
          <Text variant="headline" align="center">
            {t`No background tasks yet`}
          </Text>
          <Text variant="subheadline" color="tertiary" align="center">
            {t`When this session hands work to a subagent, you can follow it here.`}
          </Text>
        </View>
      ) : null}
      <Group
        id="running"
        title={t`Running`}
        tasks={running}
        now={now}
        open={shown.running}
        onToggle={() => onShown({ ...shown, running: !shown.running })}
        onPick={onPick}
      />
      <Group
        id="finished"
        title={t`Finished`}
        tasks={finished}
        now={now}
        open={shown.finished}
        onToggle={() => onShown({ ...shown, finished: !shown.finished })}
        onPick={onPick}
      />
    </View>
  );
  return (
    <DetailSheet
      label={t`Background tasks`}
      docks
      expanded={expanded}
      aside={aside}
      avoidKeyboard={false}
      // on a phone the body is a fixed box with a list that scrolls inside it (SheetBody); the side panel scrolls as the shared frame does, but a task's page is a list of its own
      scroll={!phone && task === undefined}
      onDismiss={onClose}
      onBack={task ? () => onPick(undefined) : onClose}
      header={
        page ? (
          <View style={styles.head}>
            <View style={styles.titleRow}>
              <Text variant="title.3" accessibilityRole="header" numberOfLines={3} style={styles.fill}>
                {page.text}
              </Text>
              <PressableScale
                onPress={() => onPick(undefined)}
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={t`All tasks`}
                testID="code-task-back"
                style={styles.back}
              >
                <SymbolView name={CHEVRON_LEFT} size={13} tintColor={colors.text.secondary} />
                <Text variant="subheadline" color="secondary">
                  {t`All tasks`}
                </Text>
              </PressableScale>
            </View>
            <StatusLine task={page} now={now} />
          </View>
        ) : (
          <View style={styles.titleRow}>
            <Text variant="title.3" accessibilityRole="header">
              {t`Background tasks`}
            </Text>
            <Count value={pillOf(tasks)} />
          </View>
        )
      }
    >
      {Platform.OS === "android" && phone && task?.kind === "agent" ? (
        // one place in the tree for the page, held or shown, so it is not made again when it takes the list's place
        <View testID="code-tasks-body" style={{ height: sheetBodyHeight(windowH, false) }}>
          {held !== undefined ? (
            <SheetBody phone full={false}>
              {groups}
            </SheetBody>
          ) : null}
          <View
            style={[styles.pageBox, { height: sheetBodyHeight(windowH, false) }, held !== undefined ? styles.held : null]}
            pointerEvents={held !== undefined ? "none" : "auto"}
            importantForAccessibility={held !== undefined ? "no-hide-descendants" : "auto"}
            accessibilityElementsHidden={held !== undefined}
          >
            <TaskPage sessionKey={sessionKey} task={task} onDrawn={onDrawn} />
          </View>
        </View>
      ) : (
        <SheetBody phone={phone} full={false} list={task !== undefined}>
          {task ? <TaskPage sessionKey={sessionKey} task={task} /> : groups}
        </SheetBody>
      )}
    </DetailSheet>
  );
}

/** How many tasks are running, in a pill by the title; no pill while none is. */
function Count({ value }: { value: number | undefined }) {
  const { colors } = useTheme();
  if (value === undefined) return null;
  return (
    <View style={[styles.count, { backgroundColor: colors.bg.sheetWell }]}>
      <Text variant="footnote" color="secondary" style={styles.tabular}>
        {value}
      </Text>
    </View>
  );
}

/** A group of the list, "Running" or "Finished", with how many it holds; it closes and opens on a press. */
function Group({
  id,
  title,
  tasks,
  now,
  open,
  onToggle,
  onPick,
}: {
  /** What the test and the code know the group by: `title` is the person's words and follows the language. */
  id: "running" | "finished";
  title: string;
  tasks: readonly CodeTask[];
  now: number;
  open: boolean;
  onToggle: () => void;
  onPick: (id: string) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  if (tasks.length === 0) return null;
  const count = tasks.length;
  return (
    <View style={styles.group}>
      <PressableScale
        onPress={onToggle}
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={t`${title}, ${count}`}
        accessibilityState={{ expanded: open }}
        testID={`code-tasks-${id}`}
        style={styles.groupHead}
      >
        <SymbolView name={open ? CHEVRON_DOWN : CHEVRON_RIGHT} size={13} tintColor={colors.text.secondary} />
        <Text variant="headline" style={styles.fill}>
          {title}
        </Text>
        <Text variant="subheadline" color="tertiary" style={styles.tabular}>
          {tasks.length}
        </Text>
      </PressableScale>
      {open ? tasks.map((task) => <TaskRow key={task.id} task={task} now={now} onPress={() => onPick(task.id)} />) : null}
    </View>
  );
}

/** The colour of a task's dot: going is green, done is blue, a failure is red, the rest are quiet. */
function useDot(task: CodeTask): string {
  const { colors } = useTheme();
  if (isRunning(task)) return colors.status.successSolid;
  if (task.state === "finished") return colors.accent.solid;
  return task.state === "failed" ? colors.status.dangerSolid : colors.text.tertiary;
}

function TaskRow({ task, now, onPress }: { task: CodeTask; now: number; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const dot = useDot(task);
  const line = factsLine(task, now);
  const text = task.text;
  const state = stateWords(task.state);
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={t`${text}, ${state}, ${line}`}
      accessibilityHint={t`Shows what it did`}
      testID={`code-task-${task.id}`}
      style={[
        styles.row,
        { backgroundColor: colors.bg.sheetWell },
        task.state === "failed" ? { borderWidth: 1, borderColor: colors.status.dangerSolid } : null,
      ]}
    >
      <View style={styles.mark}>
        <SymbolView
          name={task.kind === "agent" ? { ios: "person", android: "person", web: "person" } : { ios: "terminal", android: "terminal", web: "terminal" }}
          size={18}
          tintColor={colors.text.secondary}
        />
      </View>
      <View style={styles.body}>
        <View style={styles.top}>
          <Text variant="subheadline.strong" style={styles.fill} numberOfLines={2}>
            {task.text}
          </Text>
          <View style={styles.state}>
            <View style={[styles.dot, { backgroundColor: dot }]} />
            <Text variant="footnote" color="secondary">
              {stateWords(task.state)}
            </Text>
          </View>
          <SymbolView name={CHEVRON_RIGHT} size={13} tintColor={colors.text.tertiary} />
        </View>
        <Text variant="footnote" color="tertiary" style={styles.tabular} testID={`code-task-facts-${task.id}`}>
          {line}
        </Text>
      </View>
    </PressableScale>
  );
}

/**
 * A task's page head: "● Running  Sonnet 5.5 · 14m 17s · 477.6k tokens · 192 tool uses", or once it has ended "● Done  Sonnet 5.5 · Completed 10m ago · ran 4s ·
 * 41.2k tokens · 1 tool use", and under it when it started and, once it has, finished.
 */
function StatusLine({ task, now }: { task: CodeTask; now: number }) {
  useLanguageUpdates();
  const dot = useDot(task);
  return (
    <View style={styles.statusBlock}>
      <View style={styles.statusLine} testID="code-task-status">
        <View style={[styles.dot, { backgroundColor: dot }]} />
        <Text variant="subheadline" color="secondary" style={[styles.status, styles.tabular]}>
          {stateWords(task.state)}
          {"  "}
          {factsLine(task, now)}
        </Text>
      </View>
      {timesOf(task).map((line) => (
        <Text key={line} variant="footnote" color="tertiary" style={styles.tabular} testID="code-task-time">
          {line}
        </Text>
      ))}
    </View>
  );
}

/** One task's own lines: a sub-agent's transcript, or what a command printed. */
function TaskPage({ sessionKey, task, onDrawn }: { sessionKey: string; task: CodeTask; onDrawn?: () => void }) {
  useLanguageUpdates();
  const source = useCode((s) => s.source);
  const session = useSession(sessionKey);
  const going = isRunning(task);
  const insets = useSafeAreaInsets();
  if (task.kind === "agent") {
    return (
      <TaskTranscript
        key={task.id}
        source={source}
        session={session}
        task={task.id}
        going={going}
        empty={t`Nothing here yet.`}
        bottomInset={Math.max(insets.bottom, layout.sheetPad)}
        onDrawn={onDrawn}
      />
    );
  }
  return <CommandPage source={source} session={session} task={task.id} going={going} bottomInset={Math.max(insets.bottom, layout.sheetPad)} />;
}

/**
 * A command's page: what it printed, as the host sent it, plain text in a well that scrolls. It opens at the newest output and the older output is read as the top
 * comes near, as the steps are (no button, no cap): the page above is asked for when the scroll is within a screen of the top, and when everything held fits on the
 * screen with more above it. The lines above are put in without moving what is on screen.
 */
function CommandPage({
  source,
  session,
  task,
  going,
  bottomInset,
}: {
  source: ReturnType<typeof useCode.getState>["source"];
  session: Session | undefined;
  task: string;
  going: boolean;
  /** The room under the well: the sheet's own bottom edge. */
  bottomInset: number;
}) {
  const read = useTaskLines(source, session, task, going, false);
  const scroller = useRef<ScrollView>(null);
  // where the well stands: how far it is scrolled, how tall it and its contents are, the first line number held when last drawn, and whether it follows the end
  const at = useRef({ y: 0, view: 0, content: 0, top: Number.POSITIVE_INFINITY, follows: true, opened: false });
  const { hasEarlier, paging, showEarlier } = read;
  const top = read.window?.top ?? Number.POSITIVE_INFINITY;
  const askAbove = useCallback(() => {
    const now = at.current;
    // near the top, or the lines held do not fill the well
    if (hasEarlier && !paging && (now.y < now.view || now.content <= now.view)) void showEarlier();
  }, [hasEarlier, paging, showEarlier]);
  const grew = (_w: number, h: number) => {
    const now = at.current;
    if (!now.opened) {
      now.opened = true;
      now.follows = true;
      now.y = Math.max(0, h - now.view);
      scroller.current?.scrollToEnd({ animated: false });
    } else if (top < now.top) {
      // lines came in above: the screen keeps what it showed
      now.y += h - now.content;
      scroller.current?.scrollTo({ y: now.y, animated: false });
    } else if (now.follows) {
      now.y = Math.max(0, h - now.view);
      scroller.current?.scrollToEnd({ animated: false });
    }
    now.content = h;
    now.top = top;
    askAbove();
  };
  if (read.phase === "reading") {
    return (
      <Text variant="body" color="secondary" align="center" style={styles.quiet}>
        {t`Reading…`}
      </Text>
    );
  }
  if (read.phase === "missing") {
    return (
      <Text variant="body" color="secondary" align="center" style={styles.quiet}>
        {t`That one can’t be read right now.`}
      </Text>
    );
  }
  const lines = read.window?.lines ?? [];
  return lines.length === 0 ? (
    <Text variant="body" color="secondary" align="center" style={styles.quiet}>
      {t`It hasn’t printed anything yet.`}
    </Text>
  ) : (
    <Output
      lines={outputOf(lines)}
      bottomInset={bottomInset}
      scroller={scroller}
      onLayout={(height) => {
        at.current.view = height;
        askAbove();
      }}
      onScroll={(y, view, content) => {
        const now = at.current;
        now.y = y;
        now.view = view;
        now.content = content;
        now.follows = y + view >= content - 24;
        askAbove();
      }}
      onContentSizeChange={grew}
    />
  );
}

/** What a command printed, as the host sent it: plain text in a well that scrolls. */
function Output({
  lines,
  bottomInset,
  scroller,
  onLayout,
  onScroll,
  onContentSizeChange,
}: {
  lines: readonly string[];
  bottomInset: number;
  scroller: RefObject<ScrollView | null>;
  onLayout: (height: number) => void;
  onScroll: (y: number, view: number, content: number) => void;
  onContentSizeChange: (width: number, height: number) => void;
}) {
  const { colors } = useTheme();
  return (
    <ScrollView
      ref={scroller}
      style={[styles.output, { backgroundColor: colors.bg.sheetWell, marginBottom: bottomInset }]}
      contentContainerStyle={styles.outputContent}
      scrollEventThrottle={64}
      onLayout={(e) => onLayout(e.nativeEvent.layout.height)}
      onScroll={(e) => onScroll(e.nativeEvent.contentOffset.y, e.nativeEvent.layoutMeasurement.height, e.nativeEvent.contentSize.height)}
      onContentSizeChange={onContentSizeChange}
    >
      {lines.map((line, i) => (
        <Text key={i} variant="mono.small" color="secondary">
          {line}
        </Text>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  paneFill: { flex: 1, minHeight: 0 },
  paneList: { paddingHorizontal: 12, paddingBottom: 16 },
  paneStatus: { paddingHorizontal: 16, paddingVertical: 8 },
  aside: { flexDirection: "row", alignItems: "center", gap: 4 },
  act: { width: 32, height: 32, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  head: { gap: 6 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  fill: { flex: 1 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 32, paddingStart: 4 },
  count: { minWidth: 24, height: 24, paddingHorizontal: 8, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
  groups: { gap: 14 },
  empty: { alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 48, paddingHorizontal: 16 },
  // a task's page on a phone: the box SheetBody gives a list of its own, out of sight and out of the layout while the list is still on screen
  pageBox: { minHeight: 0, paddingHorizontal: layout.sheetPad },
  held: { position: "absolute", top: 0, start: 0, end: 0, opacity: 0 },
  group: { gap: 8 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    minHeight: 64,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  mark: { width: 22, alignItems: "center", paddingTop: 2 },
  body: { flex: 1, gap: 2 },
  top: { flexDirection: "row", alignItems: "center", gap: 10 },
  state: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusBlock: { gap: 2 },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  status: { flex: 1 },
  quiet: { paddingVertical: 28, paddingHorizontal: 12 },
  output: { flex: 1, minHeight: 0, borderRadius: 12 },
  outputContent: { padding: 12 },
});
