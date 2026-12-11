/**
 * Tasks (the tab that was Things; the code keeps the name): what Sylo is carrying for you, as a to-do list. List screen; the route file
 * (app/(app)/things/index.tsx) only renders this.
 *
 * DESIGN INTENT
 *  1. One vertical list in three collapsible sections: Now, To Do and Done. Each
 *     section is a coloured dot and name with its count, folds with a tap on it, and shows its first few tasks with "Show more" for the rest.
 *     When Sylo is working on something Now comes first, with every task running from every chat; with nothing running To Do comes first and Now stays below it
 *     saying so (./tasks.ts). Done is always last.
 *  2. A task is a row, not a card: a quiet mark on the leading edge (a thin ring, as a checkbox is; the section says where
 *     it stands), its title, and under it one line, Sylo's latest. A section past eight tasks reads under month headings. Tapping a task opens
 *     it (ThingPage): the title, what it is, and its activity as a timeline of what Sylo did, step by step, and when. It opens as the app's
 *     one sheet over the list (ThingSheet) on every platform.
 *  3. No checkboxes. Nothing in the list is yours to tick: Sylo does the tasks. A task is finished by Sylo (a check mark), or by you on its
 *     page (Mark done, Stop), with Undo.
 *  4. Sylo speaks for each task in her own words, first person and specific, with the honest small print under it.
 *  5. Starting a task is a message, not a form: the + at the top (./start-task.ts) puts "I want to start a task: " in Chat's composer,
 *     focused, and you finish it and send it yourself.
 *  6. Quiet by default. Nothing animates when the tab appears (tabs are 100+/day). Motion is spent on what you cause: a task moving between
 *     sections, or a section folding.
 *  7. Loading is honest: while the list's first read is on its way (the source's `loading`), its bones hold the list's own layout under one
 *     light (ui/Skeleton), then the tasks crossfade in where their bones were. Never an empty list that fills, never a fake delay.
 *  8. One screen, two sources (./source.ts, ./shape.ts). A signed-in build's tasks are your Sylo's background runs and the routines it
 *     lists (./live.ts): a running run, or one waiting on you, is in Now; a routine with its next time is To Do; what ended while the
 *     app has been open is Done, and says so. A run has no steps beside what this device heard of it, so its activity is that; a routine has
 *     none, and its page draws none. The sample-data build fills the same sections from its samples (./sample.ts).
 *     Nothing here asks which build it is in; it draws what its source gives.
 *
 * Dev (headless, the sample-data build): ?state=default|needs|idle|many|hundreds|done|empty|loading (`loading`: the first read on its way,
 * with `autoplay=read` it lands) · ?autoplay=1 (marks Maya’s passport done, then Undo; `loop` repeats
 * it; `answer` runs the Chat hand-off) · ?slow=2|5|10 (MOTION_SCALE) · ?delay=<ms> (the
 * first beat, for recordings) · ?open=<id> (opens that task, as a tap would) · ?at=9:41 (pins the clock to the simulator's frozen status bar) ·
 * ?reminders=none|one|several|wordless|long|away|many (the sample build's reminders, ./reminder-mock.ts) · ?y=<offset>|end · ?rm=1. Detail: /things/<id> (see ThingDetail). Lab: src/features/things/devRoutes.ts.
 * ?runs=going|labels|needs|hand|done|empty|slow|first|offline|unread: a signed-in build's Tasks on a pretend
 * session's runs (./dev-runs.ts).
 */

import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { setA11yOverride, setMotionScale, useTheme } from "@/design";
import { taskHref } from "@/features/background/task";
import { useLanguageUpdates } from "@/i18n/Provider";
import { NavVeil } from "@/nav/NavVeil";
import { TabHeader } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useScrollEdge } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { Skeleton } from "@/ui/Skeleton";
import { runRemindersDev, runThingsDev, runTodosDev } from "./dev";
import { standInRuns } from "./dev-runs";
import { listPath, sameNavigator } from "./list-path";
import { openGate } from "./open-gate";
import { dockedDetail, PathWatch, pathNow } from "./press-from";
import { useRowHeld } from "./row-held";
import { isRun } from "./run-link";
import { useThingsSource } from "./source";
import { startTask } from "./start-task";
import { ThingsBones } from "./ThingsBones";
import { ThingsGroups, useTaskPlan } from "./ThingsGroups";
import { ThingsList } from "./ThingsList";
import { Empty, Footnote, ThingsToast, Unavailable } from "./ThingsParts";
import { setDevClock } from "./time";
import type { Thing } from "./types";
import { useNow } from "./useNow";

export function ThingsScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{
    state?: string;
    autoplay?: string;
    y?: string;
    rm?: string;
    at?: string;
    slow?: string;
    delay?: string;
    open?: string;
    runs?: string;
    facts?: string;
    todos?: string;
    see?: string;
    reminders?: string;
  }>();
  // dev: pin the clock before the first read (`?at=9:41` matches the simulator's frozen status bar)
  useState(() => setDevClock(params.at));
  const now = useNow();
  // the list, its words and each thing's acts: your Sylo's runs, or the sample build's samples (./source.ts)
  const source = useThingsSource();
  // the list's first read (the source's; dev: `?state=loading`, landed by `autoplay=read`)
  const [devLoading, setDevLoading] = useState(() => __DEV__ && params.state === "loading");
  const loading = source.loading || devLoading;

  // dev: load a sample set, force Reduce Motion, run the autoplay script (headless verification; ./dev.ts)
  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    const slow = Number(params.slow);
    if (slow === 2 || slow === 5 || slow === 10) setMotionScale(slow);
    standInRuns(params.runs);
    const stopThings = runThingsDev(params, pathNow(), () => setDevLoading(false));
    const stopTodos = runTodosDev(params);
    runRemindersDev(params);
    return () => {
      stopThings?.();
      stopTodos?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const plan = useTaskPlan(source);
  const listRef = useRef<LegendListRef>(null);
  const edge = useScrollEdge();
  // the page's +: at the end of the header row on a phone, of the title's row beside a rail
  const start = startTask();
  // the list scrolls by offset, where the tab's top press and the dev scroll ask for `scrollTo`
  const scrollRef = useMemo(
    () => ({ current: { scrollTo: ({ y, animated }: { y: number; animated: boolean }) => void listRef.current?.scrollToOffset({ offset: y, animated }) } }),
    [],
  );
  // dev: `?y=<offset>|end` parks the list once it has laid out (with `?open=`, `y` is for the pushed page, not this one)
  useEffect(() => {
    const y = params.open ? undefined : params.y;
    if (!__DEV__ || !y) return;
    const t = setTimeout(
      () => (y === "end" ? listRef.current?.scrollToEnd({ animated: false }) : listRef.current?.scrollToOffset({ offset: Number(y) || 0, animated: false })),
      1100,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useScrollTop("things", scrollRef);
  // a run is a task: it opens the one task detail, wherever it is tapped; to-dos, routines and samples keep their own page.
  // Beside an open task, the next takes its place and the page stays one deep, so Back and Escape leave to the list at once. Within one navigator that
  // is a replace; a to-do (a page of the tabs) and a run (a page of the root stack) are not, and a replace across them swaps the whole app shell out or
  // mounts a second one: there the open page goes back first and the next is pushed once the back has landed
  // A second press while the first is on its way does nothing (./open-gate.ts): it would push the page twice, or pop the list under a back.
  const gate = useRef(openGate(Date.now, pathNow)).current;
  const open = (t: Thing) => {
    if (!gate.enter()) return;
    const href = isRun(t.id) ? taskHref(t.id) : (`${listPath(pathNow())}/${t.id}` as Href);
    if (!dockedDetail()) router.push(href);
    else if (sameNavigator(pathNow(), String(href))) router.replace(href);
    else if (router.canGoBack()) {
      gate.pin();
      router.back();
      requestAnimationFrame(() => {
        router.push(href);
        gate.unpin();
      });
    } else router.push(href);
  };
  const none = !loading && source.things.length === 0;
  // nothing read is not "nothing there": a list that can't be read says so in place of the empty state
  const unread = none && source.unavailable !== null;
  const empty = none && !unread;

  const rowHeld = useRowHeld((s) => s.held);
  const page = (
    <ThingsList
      source={source}
      plan={plan}
      now={now}
      onOpen={open}
      drawn={!unread && !empty && !loading}
      listRef={listRef}
      style={styles.fill}
      // the side gutters are the list's own (ThingsList's `Framed`), not this style: on web the list lays its rows out apart from its header,
      // and the page's column would be centred differently in each
      contentContainerStyle={StyleSheet.flatten([styles.content, { paddingTop: insets.top, paddingBottom: insets.bottom + CLEAR }])}
      // the list is a LegendList, which hands every prop to its scroller: on the web a key with no value still reached the page's element and React warned of it
      // a held row moves under the finger: the list holds still meanwhile (./Reorder.tsx)
      scrollProps={{
        onScroll: edge.onScroll,
        onContentSizeChange: edge.onContentSizeChange,
        onLayout: edge.onLayout,
        scrollEventThrottle: 16,
        scrollEnabled: !rowHeld,
      }}
      header={
        <>
          <TabTitle title={t`Tasks`} action={start} />
          {unread && source.unavailable ? (
            <Unavailable words={source.unavailable} />
          ) : empty ? (
            <Empty words={source.words} />
          ) : (
            // the list's first read on its way: its bones, one light across them (ui/Skeleton)
            <Skeleton loading={loading} label={t`Loading your tasks`} bones={<ThingsBones />}>
              <ThingsGroups source={source} plan={plan} now={now} onOpen={open} />
            </Skeleton>
          )}
        </>
      }
      // the small print moves with Done's rows above it, which the list places at once as a thing moves in or out of Done (./ThingsList.tsx): a settle of
      // its own trailed them for a third of a second
      footer={<Footnote source={source} empty={empty} />}
    />
  );

  const toast = (
    <>
      <ThingsToast undo={source.undo} bottom={insets.bottom + 12} />
      <PathWatch />
    </>
  );

  // iOS: the ScrollView stays the screen's first view, so UIKit finds it for the large title and the
  // tab bar's automatic insets
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {page}
      <NavVeil bottom={insets.bottom} />
      <TabHeader progress={edge.progress} action={start} />
      {toast}
    </View>
  );
}

/** pt between the last line and the glass (the bar's own inset is in the safe area). */
const CLEAR = 24;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 4, paddingBottom: CLEAR },
});
