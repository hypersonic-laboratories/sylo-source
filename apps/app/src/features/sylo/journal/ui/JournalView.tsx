/**
 * The Journal: what your Sylo did, by the day, week, month and year, with the day, then the item, then its record one tap apart.
 *
 *   ( Day | Week | Month | Year )           the range control
 *   ‹ Nov 2026                              the way up
 *   Today                      Today  ‹ ›   the title, and the way to Today and to the span before and after
 *   SO FAR TODAY                 12 things  Today's running line, or the summary written when the span ended
 *   ▂▃▅▇▅▃▂ …                               stacked bars, one unit a range: a day by hours, a week and a month by days, a year by months
 *   (Chat 3) (Tasks 2) (Remote 4) (Other 2) the groups of the span; a tap lights one, Other opens
 *   rows                                    the day's items, or the days, weeks or months one step down
 *
 * A month is Leo's calendar and a year is its twelve months as bars. Swiping the chart pages to the span before or after; the neighbours are read in advance.
 * It draws what is held at once (the device's cache, then what your Sylo last said) and the read refreshes it in place.
 */

import { t } from "@lingui/core/macro";
import { useGlobalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { useShallow } from "zustand/react/shallow";
import { markReady } from "@/core/perf/marks";
import { useTheme } from "@/design";
import { openMessage } from "@/features/chat/open-message";
import { useHub } from "@/features/hub/use-hub";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Skeleton, SkeletonBlock, SkeletonText, Text } from "@/ui";
import { Empty, leaveTo, leaveWith } from "../../parts";
import { listCalm } from "../calm";
import { recordOf } from "../items/create";
import { type Counts, type ItemGroup, slicesOf, sumCounts, totalOf } from "../items/groups";
import {
  addDays,
  canGoLater,
  dateOf,
  daysOfMonth,
  daysOfWeek,
  hourWords,
  mon3,
  monthsOfYear,
  periodOf,
  type Range,
  shift,
  spanWords,
  startOf,
  titleOf,
  weekStart,
} from "../items/span";
import { installDevItems, SAMPLE_APP_NAMES, useJournalItems } from "../items/store";
import { type AppPages, targetOf } from "../items/target";
import type { DayData, JournalItemWire, PeriodData } from "../items/types";
import {
  appTotals,
  type Bucket,
  bodyOf,
  countsByDay,
  dayClock,
  goingLines,
  hourBuckets,
  newestFirst,
  overLines,
  spanBuckets,
  thingsIn,
  totalsOf,
} from "../items/view";
import type { AppNames } from "../items/words";
import { type Clock, deviceOffset, hourIn, minuteIn } from "../items/zone";
import { thingsLine } from "../words";
import { CalendarMonth, Legend, Pager, StackedBars } from "./charts";
import { JournalHeader } from "./look";
import { NavProvider, type NavStart, useNav } from "./nav";
import { dayPart, Headline, ItemRow, LiveRow, monthPart, PartRow, RecordView } from "./rows";

/** The hub apps as the Hub's catalogue knows them (and the sample build's own): each one's name, and the id of its page in the Hub. */
type Apps = { readonly names: AppNames; readonly pages: AppPages };
function useApps(): Apps {
  const hub = useHub();
  return useMemo(() => {
    const names = new Map<string, string>(Object.entries(SAMPLE_APP_NAMES));
    const pages = new Map<string, string>();
    if (hub.status === "ready")
      for (const entry of hub.catalogue.apps) {
        names.set(`a-${entry.app}`, entry.title);
        pages.set(`a-${entry.app}`, entry.id);
      }
    return { names: (app) => names.get(app), pages: (app) => pages.get(app) };
  }, [hub]);
}

const runningWords = (count: number, going: number) => {
  const things = thingsLine(count);
  return going > 0 ? t`${things} so far, ${going} going.` : t`${things} so far.`;
};

export function JournalTab({ now }: { now: number }) {
  const routed = useGlobalSearchParams<{ journal?: string; range?: string; d?: string; hr?: string; solo?: string; item?: string }>();
  // dev only: the address a headless look was opened on (the router drops what the screen did not declare)
  const params = __DEV__ && typeof window !== "undefined" ? { ...Object.fromEntries(new URLSearchParams(window.location?.search ?? "")), ...routed } : routed;
  // dev: a calm state of the sample build to look at (`?journal=empty`), installed before the first read
  useState(() => installDevItems(params.journal));
  const today = useJournalItems((s) => s.today);
  const start = useMemo<NavStart>(
    () => ({
      ...(params.range === "week" || params.range === "month" || params.range === "year" || params.range === "day" ? { range: params.range } : {}),
      ...(params.d === undefined ? {} : { day: params.d }),
      ...(params.hr === undefined ? {} : { hour: Number(params.hr) }),
      ...(params.solo === undefined ? {} : { solo: params.solo }),
      ...(params.item === undefined ? {} : { item: params.item }),
    }),
    [params.range, params.d, params.hr, params.solo, params.item],
  );
  useEffect(() => {
    // the clock of the person's own day: a new one starts on its own once the launch's cache has told the day (what changes is followed by the store itself)
    void useJournalItems.getState().warm();
  }, []);
  return (
    <NavProvider today={today} start={start} key={params.journal ?? ""}>
      <Body now={now} />
    </NavProvider>
  );
}

const slotOf = (range: Exclude<Range, "day">, day: string) => {
  const p = periodOf(range, day);
  return { kind: p.kind as Exclude<typeof p.kind, "day">, key: p.key, slot: `${p.kind}:${p.key}` };
};

/** Asks for what a span draws: the span first, then the ones either side so a swipe lands on something drawn. */
function useLoad(range: Range, day: string, today: string) {
  useEffect(() => {
    const store = useJournalItems.getState();
    const read = (r: Range, d: string) => {
      if (startOf(r, d) > today) return Promise.resolve();
      if (r === "day") return store.loadDay(d);
      const { kind, key } = slotOf(r, d);
      return store.loadPeriod(kind, key);
    };
    // a day or a week sits in its month's calendar and a month in its year's: the span above is read too
    void (async () => {
      await read(range, day);
      if (range !== "year") void read(range === "day" || range === "week" ? "month" : "year", day);
      await Promise.all([read(range, shift(range, day, -1)), canGoLater(range, day, today) ? read(range, shift(range, day, 1)) : Promise.resolve()]);
    })();
  }, [range, day, today]);
}

function Body({ now }: { now: number }) {
  useLanguageUpdates();
  const nav = useNav();
  const apps = useApps();
  const { range, day, today } = nav;
  const days = useJournalItems((s) => s.days);
  const periods = useJournalItems((s) => s.periods);
  const pending = useJournalItems((s) => s.pending);
  const failed = useJournalItems((s) => s.failed);
  useLoad(range, day, today);

  const slot = range === "day" ? `day:${day}` : slotOf(range, day).slot;
  const held = range === "day" ? days[day] !== undefined : periods[slot] !== undefined;
  const why = failed[slot];
  const loading = pending[slot] !== undefined;
  const year = periods[`year:${today.slice(0, 4)}`];
  const todayDay = days[today];
  // the whole Journal is empty: the year read has no day in it and Today has no item
  const allEmpty = year !== undefined && year.days.length === 0 && todayDay !== undefined && todayDay.items.length === 0 && todayDay.live.length === 0;
  useEffect(() => {
    markReady("sylo", held || why !== undefined || allEmpty);
  }, [held, why, allEmpty]);

  const shape = bodyOf({
    opened: nav.opened !== undefined,
    allEmpty,
    held,
    failed: why !== undefined,
    loading,
    first: range === "day" && day === today && Object.keys(days).length === 0 && Object.keys(periods).length === 0,
  });
  if (shape.kind === "record") return <Record apps={apps} now={now} />;
  if (shape.kind === "empty") return <Empty title={t`Nothing in my journal yet`} line={t`What I do for you, day by day.`} />;
  // One span that did not come (or is still on its way) never takes the Journal's controls with it: the range, the way up and the arrows stay, so the
  // person steps on to another day or range, and Try again asks for this span only.
  if (shape.kind === "failed" && why !== undefined) {
    const calm = listCalm(why);
    return (
      <View style={{ gap: 14 }}>
        <JournalHeader />
        <Empty title={calm.title} line={calm.line}>
          {calm.again ? (
            <Button
              label={t`Try again`}
              variant="secondary"
              block={false}
              onPress={() =>
                void (range === "day"
                  ? useJournalItems.getState().loadDay(day, { fresh: true })
                  : useJournalItems.getState().loadPeriod(slotOf(range, day).kind, slotOf(range, day).key, { fresh: true }))
              }
            />
          ) : null}
        </Empty>
      </View>
    );
  }
  if (shape.kind === "loading-first") return <Skeleton loading label={t`Loading my journal`} bones={<Bones />} />;
  if (shape.kind === "loading") {
    // a later span keeps the controls and shows its own bones
    return (
      <View style={{ gap: 14 }}>
        <JournalHeader />
        <Skeleton loading label={t`Loading my journal`} bones={<Bones />} />
      </View>
    );
  }
  return (
    <View style={{ gap: 14 }}>
      <JournalHeader />
      <Pager range={range} day={day} render={(d) => <Pane range={range} day={d} now={now} />} />
      <Beneath apps={apps} now={now} />
    </View>
  );
}

function Bones() {
  return (
    <View style={{ gap: 14 }}>
      <SkeletonBlock height={40} radius={20} />
      <SkeletonText variant="title.3" widths={[120]} />
      <SkeletonText variant="body.long" lines={2} widths={["90%", "60%"]} />
      <SkeletonBlock height={96} radius={8} />
    </View>
  );
}

/** What one span holds, as the store has it. */
function useSpan(
  range: Range,
  day: string,
  now: number,
): {
  buckets: Bucket[];
  summary: DayData["summary"];
  count: number;
  dayData: DayData | undefined;
  period: PeriodData | undefined;
  /** The person's clock for the day (../items/zone.ts): minutes east of UTC. */
  clock: Clock;
} {
  const today = useJournalItems((s) => s.today);
  const dayData = useJournalItems((s) => s.days[day]);
  const period = useJournalItems((s) => (range === "day" ? undefined : s.periods[slotOf(range, day).slot]));
  // only Today reads the clock: a day gone by does not draw again each minute
  const clock = day === today ? now : 0;
  // the span above supplies the neighbours' counts that a Day's own read doesn't: not drawn, only for the title's count
  return useMemo(() => {
    if (range === "day") {
      const items = dayData?.items ?? [];
      // a conversation of today whose turn is over is a thing done so far: it counts, and sits in the hour of its last message
      const over = overLines(dayData);
      const buckets = hourBuckets(items, day, today, clock, over);
      return { buckets, summary: dayData?.summary, count: thingsIn(dayData), dayData, period, clock: dayClock(day, items, today, clock, over) };
    }
    const buckets = spanBuckets(range, day, period, today);
    return { buckets, summary: period?.summary, count: totalOf(totalsOf(buckets)), dayData: undefined, period, clock: deviceOffset };
  }, [range, day, today, dayData, period, clock]);
}

/** One pane of the pager: the headline of a span and its chart. */
function Pane({ range, day, now }: { range: Range; day: string; now: number }) {
  const nav = useNav();
  const { today } = nav;
  const { buckets, summary, count, dayData, period, clock } = useSpan(range, day, now);
  const slices = useMemo(() => slicesOf(totalsOf(buckets)), [buckets]);
  const by = useMemo(() => countsByDay(period), [period]);
  const countsOf = (d: string): Counts => by.get(d) ?? {};
  const isToday = range === "day" ? day === today : false;
  const goingNow = isToday ? goingLines(dayData).length : 0;
  const running = isToday && count > 0 ? runningWords(count, goingNow) : undefined;
  const nowAt = isToday ? minuteIn(now, clock) / 1440 : undefined;
  return (
    <View style={{ gap: 14 }}>
      <Headline
        range={range}
        summary={summary}
        {...(running === undefined ? {} : { running })}
        count={count}
        {...(goingNow > 0 ? { going: goingNow } : {})}
        today={isToday}
        closed={canGoLater(range, day, today)}
        {...(period === undefined ? {} : { state: period.state })}
      />
      {range === "month" ? (
        <CalendarMonth day={day} slices={slices} countsOf={countsOf} today={today} solo={nav.solo} onDay={(d) => nav.go("day", d)} />
      ) : (
        <StackedBars
          list={buckets}
          slices={slices}
          solo={nav.solo}
          {...(range === "day" && nav.hour !== undefined ? { picked: `h${nav.hour}` } : {})}
          {...(nowAt === undefined ? {} : { nowAt })}
          onBar={(b) =>
            range === "day"
              ? nav.setHour(nav.hour === b.hour ? undefined : b.hour)
              : b.day !== undefined && (range === "year" ? nav.go("month", b.day) : nav.go("day", b.day))
          }
        />
      )}
    </View>
  );
}

/** The legend and the list under the chart, for the span shown. */
function Beneath({ apps: book, now }: { apps: Apps; now: number }) {
  const nav = useNav();
  const { range, day, today } = nav;
  const { buckets, dayData, period, clock } = useSpan(range, day, now);
  const totals = useMemo(() => totalsOf(buckets), [buckets]);
  const slices = useMemo(() => slicesOf(totals), [totals]);
  const apps = useMemo(() => appTotals(range, dayData, period), [range, dayData, period]);
  const { names, pages } = book;
  return (
    <View style={{ gap: 14 }}>
      {slices.length > 0 ? <Legend slices={slices} totals={totals} apps={apps} names={names} /> : null}
      {range === "day" ? (
        <DayList day={day} data={dayData} slices={slices} names={names} pages={pages} clock={clock} />
      ) : (
        <PartList range={range} day={day} period={period} slices={slices} today={today} />
      )}
    </View>
  );
}

function DayList({
  day,
  data,
  slices,
  names,
  pages,
  clock,
}: {
  day: string;
  data: DayData | undefined;
  slices: ReturnType<typeof slicesOf>;
  names: AppNames;
  pages: AppPages;
  clock: Clock;
}) {
  useLanguageUpdates();
  const nav = useNav();
  const { colors } = useTheme();
  const solo = nav.solo;
  const keep = useMemo<ReadonlySet<string> | undefined>(() => {
    if (solo === undefined) return undefined;
    const slice = slices.find((s) => s.id === solo);
    return new Set<string>(slice?.members ?? [solo]);
  }, [solo, slices]);
  const items = useMemo(
    () =>
      newestFirst(data).filter((item) => {
        if (nav.hour !== undefined && hourIn(item.at, clock) !== nav.hour) return false;
        return keep === undefined || keep.has(groupKey(item));
      }),
    [data, nav.hour, keep, clock],
  );
  // What is going shows when the whole day does; a conversation that is over is a thing of its hour and its group, so it is filtered as an item is.
  const whole = nav.hour === undefined && keep === undefined;
  const live = useMemo(() => {
    if (day !== nav.today) return [];
    return [
      ...(whole ? goingLines(data) : []),
      ...overLines(data).filter((line) => (nav.hour === undefined || hourIn(line.since, clock) === nav.hour) && (keep === undefined || keep.has(line.group))),
    ];
  }, [day, nav.today, nav.hour, whole, data, keep, clock]);
  const open = (item: JournalItemWire) => nav.open({ day, id: item.id });
  return (
    <View>
      {nav.hour !== undefined ? (
        <Button
          label={t`${{ hourWords: hourWords(nav.hour) }} only. Show the whole day`}
          variant="secondary"
          block={false}
          onPress={() => nav.setHour(undefined)}
        />
      ) : null}
      {live.map((line) => (
        <LiveRow
          key={`${line.group}${line.since}${line.over === true ? "o" : ""}`}
          line={line}
          names={names}
          clock={clock}
          {...(targetOf({ source: line.source }, pages) === undefined ? {} : { onPress: () => openLive(line.source, pages) })}
        />
      ))}
      {items.map((item, i) => (
        <ItemRow key={item.id} item={item} names={names} clock={clock} first={i === 0 && live.length === 0} onPress={() => open(item)} />
      ))}
      {items.length === 0 && live.length === 0 ? (
        <Text variant="subheadline" color="tertiary" style={{ paddingVertical: 20, textAlign: "center", color: colors.text.tertiary }}>
          {nav.hour !== undefined || keep !== undefined ? t`Nothing here.` : ""}
        </Text>
      ) : null}
    </View>
  );
}

const groupKey = (item: JournalItemWire): ItemGroup => {
  const app = item.source?.app;
  return app === undefined
    ? "chat"
    : app === "chat" || app === "tasks" || app === "routine" || app === "remote" || app === "import" || app === "call"
      ? app
      : "app";
};

function openLive(source: JournalItemWire["source"], pages: AppPages) {
  const target = targetOf({ source }, pages);
  if (target?.kind === "href") leaveTo(target.href);
  else if (target?.kind === "message") leaveWith(() => openMessage({ seq: target.seq }));
}

/** Week, Month and Year under the chart: the next span down that held something, newest first, each a way down to it. */
function PartList({
  range,
  day,
  period,
  slices,
  today,
}: {
  range: Exclude<Range, "day">;
  day: string;
  period: PeriodData | undefined;
  slices: ReturnType<typeof slicesOf>;
  today: string;
}) {
  useLanguageUpdates();
  const nav = useNav();
  const by = useMemo(() => countsByDay(period), [period]);
  const parts = useMemo(() => new Map((period?.parts ?? []).map((p) => [p.key, p])), [period]);
  if (period === undefined) return null;
  const sumOf = (list: readonly string[]): Counts => sumCounts(list.map((d) => by.get(d) ?? {}));
  type Row = { key: string; counts: Counts; lead: string; sub?: string; span?: string; label: string; end: string; go: () => void };
  const rows: Row[] =
    range === "week"
      ? daysOfWeek(day)
          .filter((d) => d <= today)
          .map((d) => ({ key: d, counts: by.get(d) ?? {}, ...dayPart(d), end: d, go: () => nav.go("day", d) }))
      : range === "month"
        ? [...new Set(daysOfMonth(day).map(weekStart))]
            .filter((w) => w <= today)
            .map((w) => ({
              key: w,
              counts: sumOf(daysOfWeek(w)),
              lead: String(dateOf(w)),
              sub: t`Week`,
              span: spanWords(w, addDays(w, 6)),
              label: t`Week of ${{ mon3: mon3(w) }} ${{ dateOf: dateOf(w) }}`,
              end: addDays(w, 6),
              go: () => nav.go("week", w),
            }))
        : monthsOfYear(day)
            .filter((m) => `${m}-01` <= today)
            .map((m) => ({
              key: m,
              counts: sumOf(daysOfMonth(`${m}-01`)),
              ...monthPart(m),
              end: daysOfMonth(`${m}-01`).at(-1) ?? m,
              go: () => nav.go("month", `${m}-01`),
            }));
  // the number a row says is the part's own count, as the wire adds it (a week at the edge of a month counts only the days that are this month's)
  const shown = rows
    .map((r) => ({ ...r, n: parts.get(r.key)?.count ?? totalOf(r.counts) }))
    .filter((r) => r.n > 0)
    .reverse();
  const top = Math.max(1, ...shown.map((r) => r.n));
  return (
    <View>
      {shown.map((r, i) => (
        <PartRow
          key={r.key}
          lead={r.lead}
          {...(r.sub === undefined ? {} : { sub: r.sub })}
          {...(r.span === undefined ? {} : { span: r.span })}
          headline={parts.get(r.key)?.headline}
          counts={r.counts}
          count={r.n}
          slices={slices}
          share={range === "year" ? r.n / top : 1}
          label={r.label}
          ended={r.end < today}
          first={i === 0}
          onPress={r.go}
        />
      ))}
    </View>
  );
}

/** An item's record, in place of the list. */
function Record({ apps, now }: { apps: Apps; now: number }) {
  useLanguageUpdates();
  const nav = useNav();
  const opened = nav.opened;
  const day = opened?.day;
  const id = opened?.id;
  // a fresh object each read, equal while nothing in it changed
  const state = useJournalItems(useShallow((s) => (day === undefined || id === undefined ? undefined : recordOf(s, day, id))));
  const data = useJournalItems((s) => (day === undefined ? undefined : s.days[day]));
  const today = useJournalItems((s) => s.today);
  // the whole day is asked for on opening (a link, a restore and a tap come the same way): `loadDay` reads it to its end, and `recordOf` says where the record is
  useEffect(() => {
    if (day !== undefined) void useJournalItems.getState().loadDay(day);
  }, [day]);
  const clock = useMemo(() => (day === undefined ? deviceOffset : dayClock(day, data?.items ?? [], today, day === today ? now : 0)), [day, data, today, now]);
  return (
    <RecordView
      state={state ?? { kind: "loading" }}
      names={apps.names}
      pages={apps.pages}
      clock={clock}
      backLabel={opened === undefined ? t`Journal` : titleOf("day", opened.day, nav.today)}
      onBack={() => nav.open(undefined)}
      onRetry={() => day !== undefined && void useJournalItems.getState().loadDay(day, { fresh: true })}
      onOpen={(i) => {
        const target = targetOf(i, apps.pages);
        if (target?.kind === "href") leaveTo(target.href);
        else if (target?.kind === "message") leaveWith(() => openMessage({ seq: target.seq }));
      }}
    />
  );
}
