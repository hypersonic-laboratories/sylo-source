/**
 * What the Journal view draws, worked out from what the store holds: the unit each range is drawn in (a day by its hours, a week by its days, a month by
 * its days, a year by its months), the counts under each bar and tile, and the words that go over them. Pure, so it is tested without a screen.
 */
import { plural, t } from "@lingui/core/macro";
import type { JournalItemWire, LiveLine } from "@sylo/protocol/client/journal-items";

import { type AppCounts, type Counts, countApps, countItems, sumApps, sumCounts, totalOf } from "./groups";
import { dateOf, daysOfMonth, daysOfWeek, dowName, hourWords, longDay, mon3, monthName, monthsOfYear, type Range } from "./span";
import type { DayData, PeriodData } from "./types";
import { type Clock, clockFor, hourIn } from "./zone";

export type Bucket = {
  readonly id: string;
  /** The label under the bar, when it has room for one. */
  readonly label?: string;
  /** What a screen reader and a tooltip call it. */
  readonly sub: string;
  readonly counts: Counts;
  /** What a tap on it zooms to. */
  readonly day?: string;
  readonly hour?: number;
  readonly month?: string;
  readonly future?: boolean;
};

/** The day's counts by day, from a week, month or year. */
export function countsByDay(period: PeriodData | undefined): ReadonlyMap<string, Counts> {
  return new Map((period?.days ?? []).map((d) => [d.day, d.groups as Counts]));
}

/**
 * What the Apps group holds by hub app, for the span drawn: a day from its items, a week or month from its days, a year from its months (a year's days
 * carry the groups but not the apps, to fit the frame). Empty when no hub app's work is in the span.
 */
export function appTotals(range: Range, dayData: DayData | undefined, period: PeriodData | undefined): AppCounts {
  if (range === "day") return countApps(dayData?.items ?? []);
  if (range === "year") return sumApps((period?.parts ?? []).map((p) => p.apps));
  return sumApps((period?.days ?? []).map((d) => d.apps));
}

/**
 * The person's clock for a day (./zone.ts), read from the day's items and, for Today, from now. Items, bars and the "Now"
 * line of one day all use it, so an hour means the same wherever it is drawn.
 */
export const dayClock = (day: string, items: readonly JournalItemWire[], today: string, now: number, over: readonly LiveLine[] = []): Clock =>
  clockFor(day, [...items.map((i) => i.at), ...over.map((line) => line.since)], undefined, day === today ? now : undefined);

/** A line of a conversation held today whose turn is over (capability `journal_today`): finished, not going. */
export const isOver = (line: LiveLine): boolean => line.over === true;

/** What Today has that is going now: a line without `over`. */
export const goingLines = (day: DayData | undefined): readonly LiveLine[] => (day?.live ?? []).filter((line) => !isOver(line));

/** The conversations of Today that are over, newest first as the wire sends them. */
export const overLines = (day: DayData | undefined): readonly LiveLine[] => (day?.live ?? []).filter(isOver);

/** How many things a day holds: its items, and, on Today, the conversations held that have no item yet. An over line is a thing done so far; a going line is not. */
export const thingsIn = (day: DayData | undefined): number => (day?.items.length ?? 0) + overLines(day).length;

/** What a list of over lines holds, by group. */
const countLines = (lines: readonly LiveLine[]): Counts => {
  const out: Partial<Record<LiveLine["group"], number>> = {};
  for (const line of lines) out[line.group] = (out[line.group] ?? 0) + 1;
  return out;
};

/**
 * A day by its 24 hours, from its items (an item sits in the hour it was first made, on the person's clock) and, on Today, its over lines (a conversation
 * sits in the hour of its last message), so the bars are not empty beside the lines under them.
 */
export function hourBuckets(items: readonly JournalItemWire[], day: string, today: string, now: number, over: readonly LiveLine[] = []): Bucket[] {
  const clock = dayClock(day, items, today, now, over);
  const nowHour = hourIn(now, clock);
  const per: JournalItemWire[][] = Array.from({ length: 24 }, () => []);
  for (const item of items) per[Math.min(23, hourIn(item.at, clock))]?.push(item);
  const lines: LiveLine[][] = Array.from({ length: 24 }, () => []);
  for (const line of over) lines[Math.min(23, hourIn(line.since, clock))]?.push(line);
  return per.map((list, hour) => ({
    id: `h${hour}`,
    hour,
    day,
    counts: sumCounts([countItems(list), countLines(lines[hour] ?? [])]),
    sub: hourWords(hour),
    ...(hour % 6 === 0 ? { label: hourWords(hour) } : {}),
    ...(day === today && hour > nowHour ? { future: true } : {}),
  }));
}

/** A week, month or year by its days or months. A period not yet read draws empty buckets. */
export function spanBuckets(range: Exclude<Range, "day">, day: string, period: PeriodData | undefined, today: string): Bucket[] {
  const by = countsByDay(period);
  if (range === "week")
    return daysOfWeek(day).map((d, i) => ({
      id: d,
      day: d,
      counts: by.get(d) ?? {},
      label: dowName(i),
      sub: weekSub(dowName(i), mon3(d), dateOf(d)),
      ...(d > today ? { future: true } : {}),
    }));
  if (range === "month")
    return daysOfMonth(day).map((d) => ({
      id: d,
      day: d,
      counts: by.get(d) ?? {},
      sub: `${mon3(d)} ${dateOf(d)}`,
      ...([1, 8, 15, 22, 29].includes(dateOf(d)) ? { label: String(dateOf(d)) } : {}),
      ...(d > today ? { future: true } : {}),
    }));
  return monthsOfYear(day).map((m, i) => ({
    id: m,
    month: m,
    day: `${m}-01`,
    counts: sumCounts(daysOfMonth(`${m}-01`).map((d) => by.get(d) ?? {})),
    // the month's number, 1 to 12: a letter is the same for June and July and means nothing in another language, and a number is two characters at most, so it never wraps
    label: String(i + 1),
    sub: monthName(i),
    ...(`${m}-01` > today ? { future: true } : {}),
  }));
}

/** The period's total, by group. */
export const totalsOf = (buckets: readonly Bucket[]): Counts => sumCounts(buckets.map((b) => b.counts));

/** "12 things", "1 thing". */
export const thingsWords = (n: number): string => plural(n, { one: "# thing", other: "# things" });

/** What a bar says to a screen reader. */
export const bucketLabel = (b: Bucket): string => `${b.sub}: ${thingsWords(totalOf(b.counts))}`;

/** A day heading for a list row: the weekday and the date. */
export const dayWords = (day: string): { dow: string; date: number } => ({
  dow: dowName((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7),
  date: dateOf(day),
});
export { longDay };

/** The items of a day, newest first, and its repeats left folded (the wire already folds a repeat into one item with a count). */
export const newestFirst = (day: DayData | undefined): readonly JournalItemWire[] => [...(day?.items ?? [])].reverse();

const weekSub = (weekday: string, month: string, date: number) => t`${weekday} ${month} ${date}`;

const goingMore = (line: string, others: number) => t`${line}, and ${others} more going`;

/** A running line for Today: what is still going, in the words each unit's own title has. Nothing is made up. A conversation that is over is not going. */
export function goingLine(day: DayData | undefined): string | undefined {
  const live = goingLines(day);
  const first = live[0];
  if (first === undefined) return undefined;
  return live.length === 1 ? first.line : goingMore(first.line, live.length - 1);
}

/** How many of a month's days held something (for a month's tiles). */
export const busyDays = (period: PeriodData | undefined): number => period?.days.length ?? 0;

/** What the Journal's body shows, in the order it is decided. */
export type BodyKind = "record" | "empty" | "failed" | "loading-first" | "loading" | "span";

/**
 * What the body shows, and whether the range control and the period bar stay with it. One span that did not come, or is still on its way, never takes the
 * controls with it: the person steps on to another day or range from it. Only the very first read, with nothing to step from, and a Journal that holds nothing
 * at all draw without them.
 */
export function bodyOf(input: {
  readonly opened: boolean;
  readonly allEmpty: boolean;
  /** The span in view is held. */
  readonly held: boolean;
  readonly failed: boolean;
  readonly loading: boolean;
  /** Nothing was read yet, and Today is the span in view. */
  readonly first: boolean;
}): { readonly kind: BodyKind; readonly controls: boolean } {
  if (input.opened) return { kind: "record", controls: false };
  if (input.allEmpty) return { kind: "empty", controls: false };
  if (!input.held && input.failed) return { kind: "failed", controls: true };
  if (!input.held && input.loading) return input.first ? { kind: "loading-first", controls: false } : { kind: "loading", controls: true };
  return { kind: "span", controls: true };
}
