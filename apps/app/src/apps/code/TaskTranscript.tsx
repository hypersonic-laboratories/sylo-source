/**
 * A background task's page as the chat's own transcript: its brief is your bubble on the right (delivered), the worker's words are the bubbles on the left, and each
 * run of its calls is one folded row between them that a press opens (./task-items.ts). It is `features/chat/Transcript` with the chat's rows and the chat's history
 * pipeline, not a list of its own:
 *
 *   - it opens at the newest lines; the lines above are read as the top comes near (./useEarlier.ts), merged by line number above what is shown, measured off
 *     screen before they enter (`useHeldRows`, `knownRowSize`), and the rows on screen stay where they are while they land (`keepPlace`). No button, no re-read.
 *   - a task seen before paints in its first frame from what the device kept of it (./useTaskLines.ts, ./task-kept.ts), and the read behind it only adds to it; its rows
 *     are drawn at the heights they had last time (./task-sizes.ts), so the list is at its end and shown in its first layout, with nothing to measure first.
 *   - the brief is the first row, read first (it stands there while the lines below it are still on their way).
 *
 * The transcript stands on the chat's own canvas, in a rounded well of the sheet: the sheet is lighter than the chat in the dark theme, and Sylo's bubble sank into it.
 *
 * Every word of a task is the program's, so it is drawn as a thread's words are: plain, in an untrusted scope, links asking before they open.
 */
import { t } from "@lingui/core/macro";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useTheme } from "@/design";
import { ChatBones } from "@/features/chat/ChatBones";
import { knownRowSize, rowKey, useHeldRows } from "@/features/chat/held-rows";
import { LoopOwnerProvider } from "@/features/chat/loop-owner";
import { AssistantTurn, UserBubble } from "@/features/chat/Messages";
import { RowTimes } from "@/features/chat/RowStamp";
import { rowGap } from "@/features/chat/row-gap";
import type { ChatItem } from "@/features/chat/store";
import { ThreadFrame } from "@/features/chat/ThreadFrame";
import { Transcript } from "@/features/chat/Transcript";
import type { ThreadScopeValue } from "@/features/chat/thread-scope";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";
import { useFontScale } from "@/ui/useFontScale";
import { createThreadStore } from "./data/scopeStore";
import { timeIn, workingId } from "./items";
import type { Session } from "./model";
import type { CodeSource } from "./source";
import { stampsFor, taskItems } from "./task-items";
import type { TaskShown } from "./task-lines";
import { keptSizesOf, noteTaskRow, shelfOf, threadOf } from "./task-sizes";
import { useEarlier } from "./useEarlier";
import { useRowHints } from "./useRowHints";
import { keepSizes, useTaskLines } from "./useTaskLines";

/** How long after the rows stop changing the heights they were drawn at are handed to the device to keep with the lines (ms). */
const KEEP_SIZES_AFTER_MS = 800;

/** What a task holds while only its brief has come. */
const NO_LINES: TaskShown = { top: 2, lines: [], hasEarlier: false };

/**
 * The chat's rows, in this transcript's scope. A row drawn in the list (it has a `shelf`; `first`: it is the list's first, whose key is its own) says how tall it is, so the page opens again with every height known
 * (./task-sizes.ts): the rows measured off screen for a page read from above (`held`) are the held layer's own.
 */
const Row = memo(function Row({ item, prev, first, shelf }: { item: ChatItem; prev: ChatItem | undefined; first?: boolean; shelf?: string }) {
  const above = prev === undefined ? 0 : rowGap(prev, item);
  return (
    <View
      style={{ marginTop: above }}
      onLayout={shelf === undefined ? undefined : (e) => noteTaskRow(shelf, rowKey(item, first ? 0 : 1), e.nativeEvent.layout.height + above)}
    >
      {item.kind === "user" ? <UserBubble item={item} thumbs /> : <AssistantTurn id={item.id} />}
    </View>
  );
});

export function TaskTranscript({
  source,
  session,
  task,
  going,
  empty,
  bottomInset,
  onDrawn,
}: {
  source: CodeSource | undefined;
  session: Session | undefined;
  task: string;
  going: boolean;
  /** What the list is empty of: the words under the page when a task has said nothing. */
  empty: string;
  /** The room under the last row (pt): the sheet's own bottom edge. */
  bottomInset: number;
  /** Tells the sheet this page is drawn: its rows are on screen where they open, or it has none to draw (the sheet shows the page then, not before). */
  onDrawn?: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const read = useTaskLines(source, session, task, going, true);
  const thread = threadOf(session?.key ?? "", task);
  // the time each row keeps: lines held when the task was shown are history, so none of them plays an arrival
  const stampsRef = useRef<{ thread: string; ready: boolean; stamps: ReturnType<typeof stampsFor> } | undefined>(undefined);
  // made again once the first lines are in: until then the line numbers that are history are not known
  if (stampsRef.current?.thread !== thread || (!stampsRef.current.ready && read.window !== undefined)) {
    stampsRef.current = { thread, ready: read.window !== undefined, stamps: stampsFor(read.baseline) };
  }
  const stamps = stampsRef.current.stamps;

  const window = read.window ?? (read.brief === undefined ? undefined : NO_LINES);
  const all = useMemo<ChatItem[]>(
    () => (window === undefined ? [] : taskItems({ window, brief: read.brief, harness: session?.harness ?? "claude", going, stamps })),
    [window, read.brief, session?.harness, going, stamps],
  );
  // a page read from further back is held off the list until each of its rows is measured (features/chat/held-rows.ts)
  const { shown: items, held, measure, onMeasured } = useHeldRows(all, thread);
  // a page with no rows has nothing to draw: the sheet shows it at once (its bones), and does not wait. One with rows says it is drawn when its list is shown (the list's own bound,
  // Transcript PLACING_MAX_MS, is the longest that takes)
  const noRows = items.length === 0;
  useEffect(() => {
    if (noRows) onDrawn?.();
  }, [onDrawn, noRows]);
  // the next page waits until the one read has entered: while its rows are measured off screen nothing more is asked for
  const earlier = useEarlier(items, { thread, hasEarlier: read.hasEarlier, paging: read.paging, showEarlier: read.showEarlier, held: held > 0 });

  // the store the chat's rows read, and what a row can do about a message: nothing, a task's words are only read
  const [store] = useState(() => createThreadStore(all));
  useEffect(() => {
    store.setState({ items: all, activeTurnId: workingId(all), canStop: false });
  }, [store, all]);
  const scope = useMemo<ThreadScopeValue>(() => ({ store, trusted: false, can: { hold: false, report: false, remove: false } }), [store]);

  // the heights this task's rows were drawn at the last time, at this window width: the list lays a row out at its known height at once, and has nothing to measure. The
  // web's list measures a row before the browser paints it, so there it has nothing to save, and a fixed height only adds frames before the rows show (measured, 1280 px)
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  const shelf = Platform.OS === "web" ? undefined : shelfOf(thread, width, fontScale);
  // they are a hint for the first frame, and no more: Legend List trusts a fixed size, so a row that grows (a ledger opened, a call added to the last run) would keep it. Once
  // the list is shown the hints are let go and the list measures every row (Transcript `onShown`)
  const { hint, onShown } = useRowHints(shelf);
  const render = useCallback((item: ChatItem, index: number) => <Row item={item} prev={items[index - 1]} first={index === 0} shelf={shelf} />, [items, shelf]);
  const knownSize = useCallback((item: ChatItem, index: number) => hint(rowKey(item, index)) ?? knownRowSize(item, index), [hint]);
  // the heights go to the device with the task's lines (./task-kept.ts), a moment after the rows are laid out and when the page is left, so the page opens with every
  // height known after a relaunch too
  const keep = useRef(() => {});
  keep.current = () => {
    if (shelf === undefined) return;
    const sizes = keptSizesOf(
      shelf,
      width,
      fontScale,
      items.map((item, index) => rowKey(item, index)),
    );
    if (sizes !== undefined) keepSizes(session, task, sizes);
  };
  // restarts when the rows or the shelf change; `keep` reads the latest of both
  useEffect(() => {
    const timer = setTimeout(() => keep.current(), KEEP_SIZES_AFTER_MS);
    return () => clearTimeout(timer);
  }, [items, shelf]);
  useEffect(() => () => keep.current(), []);
  const renderHeld = useCallback((item: ChatItem, prev: ChatItem | undefined) => <Row item={item} prev={prev} />, []);

  // What stands in the body until its rows are on screen: the chat's bones (the shapes of a brief and its replies), from the first frame. The transcript holds this empty state
  // over its list while the rows are laid out and placed (features/chat/emptyLeaving.ts), so it stays defined once rows have come: with nothing there the sheet's body was an
  // empty panel for as long as that took (about 2.5 s on a phone). Only a read that has finished with nothing to show says so in words.
  const none =
    items.length === 0 && read.phase !== "reading" ? (
      <Text variant="body" color="secondary" align="center" style={styles.quiet}>
        {read.phase === "missing" ? t`That one can’t be read right now.` : empty}
      </Text>
    ) : (
      <ChatBones delay={0} exit="cut" />
    );

  return (
    // the chat's own ground under the chat's own bubbles: the sheet is a lighter grey than the chat in the dark theme, where Sylo's bubble would sink into it
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="code-task-transcript">
      <ThreadFrame value={scope}>
        <LoopOwnerProvider owner={workingId(all)}>
          {/* a message's own time on hover and in its menu: a row of the task's history has none, a row that arrived while it was open has the moment it did */}
          <RowTimes value={timeIn(stamps)}>
            <Transcript
              items={items}
              renderItem={render}
              topInset={0}
              bottomInset={bottomInset}
              listKey={thread}
              live={going}
              composer={null}
              keepPlace={earlier.keepPlace || held > 0}
              held={held > 0 ? { rows: measure, render: renderHeld, onSize: onMeasured } : undefined}
              knownSize={knownSize}
              onShown={onShown}
              onVisibleIdsChange={earlier.onVisibleIdsChange}
              empty={none}
              onDrawn={onDrawn}
              landsInFirstFrame
            />
          </RowTimes>
        </LoopOwnerProvider>
      </ThreadFrame>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0, borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  quiet: { paddingVertical: 28, paddingHorizontal: 12 },
});
