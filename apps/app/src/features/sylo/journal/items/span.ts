/**
 * Time as the Journal's range control reads it: a day, a week (Monday to Sunday), a month and a year, each named by the key the wire uses
 * (client protocol, rule 1047: a day `YYYY-MM-DD`, a week by its Monday, a month `YYYY-MM`, a year `YYYY`). Everything here is plain functions on day
 * strings, so the same words come out on every device and the tests need no clock.
 *
 *   spanKey("week", "2026-11-04")        // "2026-11-02"
 *   shift("month", "2026-11-04", -1)     // "2026-10-01"
 *   titleOf("week", "2026-11-04", today) // "This week"
 */
import { t } from "@lingui/core/macro";
import type { PeriodKind } from "@sylo/protocol/client/journal-items";
import { i18n } from "@/i18n";

export type Range = "day" | "week" | "month" | "year";
export const RANGES: readonly { readonly id: Range; readonly label: string }[] = [
  {
    id: "day",
    get label() {
      return t`Day`;
    },
  },
  {
    id: "week",
    get label() {
      return t`Week`;
    },
  },
  {
    id: "month",
    get label() {
      return t`Month`;
    },
  },
  {
    id: "year",
    get label() {
      return t`Year`;
    },
  },
];

const MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const utc = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const text = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

// month `i` (0 to 11) and weekday `i` (0 for Monday) in the language chosen; any year serves, 2026-01-05 is a Monday
export const monthName = (i: number): string => i18n.date(new Date(Date.UTC(2026, i, 1)), { month: "long", timeZone: "UTC" });
export const monthShort = (i: number): string => i18n.date(new Date(Date.UTC(2026, i, 1)), { month: "short", timeZone: "UTC" });
export const dowName = (i: number): string => i18n.date(new Date(Date.UTC(2026, 0, 5 + i)), { weekday: "short", timeZone: "UTC" });
export const dowNames = (): string[] => Array.from({ length: 7 }, (_, i) => dowName(i));
const dowLong = (i: number): string => i18n.date(new Date(Date.UTC(2026, 0, 5 + i)), { weekday: "long", timeZone: "UTC" });

export const addDays = (day: string, n: number): string => text(utc(day) + n * MS);
/** 0 for Monday to 6 for Sunday. */
export const dow = (day: string): number => (new Date(utc(day)).getUTCDay() + 6) % 7;
export const dateOf = (day: string): number => Number(day.slice(8, 10));
export const monthIndex = (day: string): number => Number(day.slice(5, 7)) - 1;
export const monthOf = (day: string): string => day.slice(0, 7);
export const weekStart = (day: string): string => addDays(day, -dow(day));
export const mon3 = (day: string): string => monthShort(monthIndex(day));

/** The first day of the span that holds `day`. */
export function startOf(range: Range, day: string): string {
  return range === "day" ? day : range === "week" ? weekStart(day) : range === "month" ? `${monthOf(day)}-01` : `${day.slice(0, 4)}-01-01`;
}

/** The wire's period for `range` around `day`, or none for a day (a day is read as items). */
export function periodOf(range: Range, day: string): { kind: PeriodKind; key: string } {
  return range === "day"
    ? { kind: "day", key: day }
    : range === "week"
      ? { kind: "week", key: weekStart(day) }
      : range === "month"
        ? { kind: "month", key: monthOf(day) }
        : { kind: "year", key: day.slice(0, 4) };
}

/** The same span one step earlier (-1) or later (1), as its first day. */
export function shift(range: Range, day: string, dir: 1 | -1): string {
  if (range === "day") return addDays(day, dir);
  if (range === "week") return addDays(weekStart(day), 7 * dir);
  if (range === "month") {
    const at = new Date(utc(`${monthOf(day)}-01`));
    at.setUTCMonth(at.getUTCMonth() + dir);
    return text(at.getTime());
  }
  return `${Number(day.slice(0, 4)) + dir}-01-01`;
}

export const isCurrent = (range: Range, day: string, today: string): boolean => startOf(range, day) === startOf(range, today);
/** Whether the span after this one has started: the person can't page past Today. */
export const canGoLater = (range: Range, day: string, today: string): boolean => startOf(range, shift(range, day, 1)) <= today;
/**
 * The day a screen holds after a step to the earlier (-1) or later (1) span: `picked` is the day it was holding, none when it follows Today. A step past Today
 * stays where it is; a step that lands on the span that holds Today goes back to following it (none), so a screen that was stepped back and forward still is on
 * Today when midnight passes.
 */
export function stepped(range: Range, picked: string | undefined, today: string, dir: 1 | -1): string | undefined {
  const moved = shift(range, picked ?? today, dir);
  if (startOf(range, moved) > today) return picked;
  return isCurrent(range, moved, today) ? undefined : moved;
}

export const daysOfWeek = (day: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(weekStart(day), i));
export function daysOfMonth(day: string): string[] {
  const out: string[] = [];
  for (let d = `${monthOf(day)}-01`; monthOf(d) === monthOf(day); d = addDays(d, 1)) out.push(d);
  return out;
}
export const monthsOfYear = (day: string): string[] => Array.from({ length: 12 }, (_, i) => `${day.slice(0, 4)}-${pad(i + 1)}`);

export const spanWords = (a: string, b: string): string => {
  const [monthA, dayA, monthB, dayB] = [mon3(a), dateOf(a), mon3(b), dateOf(b)];
  return monthA === monthB ? t`${monthA} ${dayA} to ${dayB}` : t`${monthA} ${dayA} to ${monthB} ${dayB}`;
};

/** "Tue, Nov 3". */
export function shortDay(day: string): string {
  const [weekday, month, date] = [dowName(dow(day)), mon3(day), dateOf(day)];
  return t`${weekday}, ${month} ${date}`;
}

/** What the period bar calls the span ("Today", "Yesterday", "Tue, Nov 3", "This week", "Oct 26 to Nov 1", "October 2026", "2026"). */
export function titleOf(range: Range, day: string, today: string): string {
  if (range === "day") return day === today ? t`Today` : day === addDays(today, -1) ? t`Yesterday` : shortDay(day);
  if (range === "week") return weekStart(day) === weekStart(today) ? t`This week` : spanWords(weekStart(day), addDays(weekStart(day), 6));
  if (range === "month") {
    const [month, year] = [monthName(monthIndex(day)), day.slice(0, 4)];
    return t`${month} ${year}`;
  }
  return day.slice(0, 4);
}

/** A day written out for a screen reader and a row ("Tuesday, November 3"). */
export function longDay(day: string): string {
  const [weekday, month, date] = [dowLong(dow(day)), monthName(monthIndex(day)), dateOf(day)];
  return t`${weekday}, ${month} ${date}`;
}

/** "7 AM", "12 PM". */
export function hourWords(h: number): string {
  if (h === 0) return t`12 AM`;
  if (h === 12) return t`12 PM`;
  const hour = h % 12;
  return h < 12 ? t`${hour} AM` : t`${hour} PM`;
}
