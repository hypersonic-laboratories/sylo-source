/**
 * The Tasks screen's scroll view: one vertical list that is virtualized, because Done holds every finished task and can run to hundreds.
 * What is above Done's rows (the title, Now, To Do and Done's heading) is the list's header and what is below them ("Show more" and the small
 * print) its footer; the rows between are the list's items, a heading for each month and a row for each task, of which only those on screen
 * (and a screen's worth beyond) are mounted. So the page looks and reads as one list, as it did when every row was drawn, and "Show more"
 * costs only the rows that come into view. Now and To Do stay in the header: they are short (a few tasks, eight before their own "Show more").
 *
 * Done's rows are plain: the list places them, so they carry none of the section rows' layout, entering and exiting animation (the section
 * folding and "Show more" are cuts, not fades).
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { memo, type ReactNode, type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";

import { useLanguageUpdates } from "@/i18n/Provider";
import { type Frame, PAGE_SCROLL, usePageFrame } from "@/nav/frame";
import { PlaceList } from "@/ui/list-place/PlaceList";

import { type DoneItem, doneItems } from "./done-list";
import { loadMoreDone, useRuns } from "./run-link";
import { useFolded } from "./sections";
import type { ThingsSource } from "./shape";
import { TaskRow } from "./TaskRow";
import { MonthHeading, ShowMore, type TaskPlan } from "./ThingsGroups";
import { DONE_SHOWN, moreWords } from "./tasks";
import type { Thing } from "./types";

/** About the height of a one-line task (title, line, padding): the list measures each row as it draws it. */
const ROW_ESTIMATE = 88;

export function ThingsList({
  source,
  plan,
  now,
  onOpen,
  drawn,
  header,
  footer,
  listRef,
  style,
  contentContainerStyle,
  scrollProps,
}: {
  source: ThingsSource;
  plan: TaskPlan;
  now: number;
  onOpen: (t: Thing) => void;
  /** Whether Done's rows are drawn: the sections are on screen, not the empty state, the bones or the unavailable note. */
  drawn: boolean;
  /** Above Done's rows, in the page's column. */
  header: ReactNode;
  /** Under Done's "Show more", in the page's column. */
  footer: ReactNode;
  listRef: RefObject<LegendListRef | null>;
  style: StyleProp<ViewStyle>;
  contentContainerStyle: StyleProp<ViewStyle>;
  /** What the scroll view takes as it is (iOS's inset behaviour, the dev scroll). */
  scrollProps?: object;
}) {
  useLanguageUpdates();
  const frame = usePageFrame();
  const done = plan.sections.find((s) => s.id === "done");
  const things = done?.things ?? NONE;
  const open = useFolded((s) => !s.folded.done);
  // Done is read in pages: twenty rows, and twenty more with each "Show more", however many have been read back already
  const [count, setCount] = useState(DONE_SHOWN);
  // when everything read back is shown, "Show more" reads the next batch of finished tasks from the journal
  const moreDone = useRuns((s) => s.moreDone);
  const loadingDone = useRuns((s) => s.loadingDone);
  const showing = drawn && open;
  // why the language: month headings are words made in doneItems
  const { i18n } = useLingui();
  const items = useMemo(() => (showing ? doneItems(things, count, now) : NONE_ITEMS), [showing, things, count, now, i18n.locale]);
  // the rows are drawn again only when the list, the words or the clock change, not when the page does (a toast, a fold)
  const drawnWith = useMemo(() => ({ source, now }), [source, now]);
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const openTask = useCallback((t: Thing) => openRef.current(t), []);
  const renderItem = useCallback(
    ({ item }: { item: DoneItem }) => (
      <Framed frame={frame}>
        {item.kind === "month" ? (
          <MonthHeading label={item.label} later={item.later} />
        ) : (
          <DoneRow thing={item.thing} now={drawnWith.now} source={drawnWith.source} onOpen={openTask} />
        )}
      </Framed>
    ),
    [frame, drawnWith, openTask],
  );

  const shown = Math.min(count, things.length);
  const hidden = things.length - shown;
  const more =
    showing && (things.length > DONE_SHOWN || moreDone) ? (
      <ShowMore
        words={moreWords({ hidden, moreDone, loadingDone, paged: true, limit: DONE_SHOWN, title: t`Done` })}
        onPress={() => {
          if (hidden > 0 || moreDone) {
            // the next twenty rows; what is not read back yet is read now
            setCount(count + DONE_SHOWN);
            if (moreDone && things.length < count + DONE_SHOWN) void loadMoreDone();
          } else setCount(DONE_SHOWN);
        }}
      />
    ) : null;

  return (
    <PlaceList
      keepId="things"
      ref={listRef}
      {...PAGE_SCROLL}
      style={style}
      contentContainerStyle={contentContainerStyle}
      data={items}
      extraData={drawnWith}
      keyExtractor={itemKey}
      getItemType={itemType}
      renderItem={renderItem}
      estimatedItemSize={ROW_ESTIMATE}
      // a row holds its own menu and press state: never reused for another task
      recycleItems={false}
      ListHeaderComponent={<Framed frame={frame}>{header}</Framed>}
      ListFooterComponent={
        <Framed frame={frame}>
          {drawn ? <View style={styles.tail}>{more}</View> : null}
          {footer}
        </Framed>
      }
      {...scrollProps}
    />
  );
}

/** A done task: its row, drawn again only when the task, the list's words or the clock change. */
const DoneRow = memo(function DoneRow({ thing, now, source, onOpen }: { thing: Thing; now: number; source: ThingsSource; onOpen: (t: Thing) => void }) {
  return <TaskRow thing={thing} now={now} source={source} onOpen={() => onOpen(thing)} />;
});

/** The page's gutters and frame around one piece of the list (nav/frame.ts), as they were around the whole page. */
function Framed({ frame, children }: { frame: Frame; children: ReactNode }) {
  // why paddingLeft/Right, not paddingHorizontal: the list spreads some styles onto a DOM element, where the shorthand is dropped
  const gutter = { paddingLeft: frame.gutter, paddingRight: frame.gutter };
  if (!frame.shared) {
    return (
      <View style={gutter}>
        <View style={frame.frame}>{children}</View>
      </View>
    );
  }
  return (
    <View style={gutter}>
      <View style={frame.frame}>
        <View style={frame.column}>{children}</View>
      </View>
    </View>
  );
}

const itemKey = (item: DoneItem) => item.key;
const itemType = (item: DoneItem) => item.kind;
const NONE: readonly Thing[] = [];
const NONE_ITEMS: DoneItem[] = [];

const styles = StyleSheet.create({
  // the section's own 8 pt under its last row
  tail: { paddingBottom: 8 },
});
