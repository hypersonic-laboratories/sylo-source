/**
 * The periods the growth screen steps through: a day, a week (Monday to Sunday), a month or a year, each by its calendar, in the device's own
 * time zone. A period has its words (a title and what is under it) and knows the one before and the one after.
 *
 *   Day     Today / Yesterday / Wed, Sep 24            Sat, Oct 24
 *   Week    This week / Last week / Sep 8 - 14         Oct 19 - 25
 *   Month   October                                    2026
 *   Year    2026                                       So far this year
 *
 * Pure: the same moment and the same now always read the same.
 */
import { plural, t } from "@lingui/core/macro";

import { i18n } from "@/i18n";

import { DAY, date, monthLabel, startOfDay } from "../../things/time";

export type Mode = "day" | "week" | "month" | "year";
/** The pills, as they read in the language on screen: a function, since the words are chosen when it is drawn. */
export function modes(): readonly { id: Mode; label: string }[] {
  return [
    { id: "day", label: t`Day` },
    { id: "week", label: t`Week` },
    { id: "month", label: t`Month` },
    { id: "year", label: t`Year` },
  ];
}
export const DEFAULT_MODE: Mode = "week";

export type Period = {
  mode: Mode;
  /** Midnight it starts at, and the midnight after it ends (ms). */
  start: number;
  end: number;
  /** It holds today. */
  current: boolean;
  /** It is the one just before the current one. */
  last: boolean;
  /** "This week", "October", "2026". */
  title: string;
  /** Under the title: the dates, or the year. */
  sub: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** English keeps its own plain words on every platform; any other language reads through `i18n.date`. */
const english = () => i18n.locale === "en";

/** A year, as a title or in a sentence: "2026", "2026년". */
function yearText(ms: number): string {
  return english() ? `${new Date(ms).getFullYear()}` : i18n.date(ms, { year: "numeric" });
}

/** A weekday and day, "Wed, Sep 24" (with the year when it isn't `now`'s). */
function weekdayDay(ms: number, now: number): string {
  return english() ? `${WEEKDAYS[new Date(ms).getDay()]}, ${dayOf(ms, now)}` : date(ms, now);
}

/** The midnight a period of this mode starts at, for a moment inside it. */
export function startOf(mode: Mode, t: number): number {
  const d = new Date(startOfDay(t));
  if (mode === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (mode === "month") d.setDate(1);
  if (mode === "year") {
    d.setMonth(0);
    d.setDate(1);
  }
  return d.getTime();
}

/** The start of the period `k` after (or before, for a negative `k`) the one starting at `start`. */
export function shifted(mode: Mode, start: number, k: number): number {
  const d = new Date(start);
  if (mode === "day") d.setDate(d.getDate() + k);
  if (mode === "week") d.setDate(d.getDate() + 7 * k);
  if (mode === "month") d.setMonth(d.getMonth() + k);
  if (mode === "year") d.setFullYear(d.getFullYear() + k);
  return d.getTime();
}

/** A day the way a range says it: "Oct 19", with the year ("Oct 19, 2025") when it is not the year `now` is in. */
function dayOf(t: number, now: number, withYear = true): string {
  const d = new Date(t);
  if (!english())
    return i18n.date(t, {
      ...(withYear && d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" as const } : {}),
      month: "short",
      day: "numeric",
    });
  const year = withYear && d.getFullYear() !== new Date(now).getFullYear() ? `, ${d.getFullYear()}` : "";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
}

/** "Oct 19 - 25", "Oct 28 - Nov 3", "Dec 29 - Jan 4, 2026" (a week's last day is the day before its end). */
export function rangeWords(start: number, end: number, now: number): string {
  const first = new Date(start);
  const lastAt = shifted("day", end, -1);
  const last = new Date(lastAt);
  if (!english()) return `${dayOf(start, now)} - ${dayOf(lastAt, now)}`;
  if (first.getFullYear() !== last.getFullYear()) return `${dayOf(start, now, false)}, ${first.getFullYear()} - ${dayOf(lastAt, now)}`;
  const tail = first.getMonth() === last.getMonth() ? `${last.getDate()}` : dayOf(lastAt, now, false);
  const year = first.getFullYear() !== new Date(now).getFullYear() ? `, ${first.getFullYear()}` : "";
  return `${dayOf(start, now, false)} - ${tail}${year}`;
}

/** "5 days ago", "3 weeks ago", "8 months ago", "2 years ago": how far back a past period is, to a first look. */
export function agoWords(start: number, now: number): string {
  const days = Math.max(0, Math.round((startOfDay(now) - start) / DAY));
  if (days < 14) return plural(days, { one: "# day ago", other: "# days ago" });
  if (days < 60) return plural(Math.round(days / 7), { one: "# week ago", other: "# weeks ago" });
  if (days < 700) return plural(Math.round(days / 30.4), { one: "# month ago", other: "# months ago" });
  return plural(Math.round(days / 365), { one: "# year ago", other: "# years ago" });
}

/** The period of this mode that holds `t`, as it reads at `now`. */
export function periodAt(mode: Mode, moment: number, now: number): Period {
  const start = startOf(mode, moment);
  const end = shifted(mode, start, 1);
  const here = startOf(mode, now);
  const current = here === start;
  const last = startOf(mode, shifted(mode, here, -1)) === start;
  const d = new Date(start);
  let title: string;
  let sub: string;
  if (mode === "day") {
    title = current ? t`Today` : last ? t`Yesterday` : weekdayDay(start, now);
    sub = current || last ? weekdayDay(start, now) : agoWords(start, now);
  } else if (mode === "week") {
    title = current ? t`This week` : last ? t`Last week` : rangeWords(start, end, now);
    sub = current || last ? rangeWords(start, end, now) : agoWords(start, now);
  } else if (mode === "month") {
    title = english() ? MONTHS_LONG[d.getMonth()] : i18n.date(start, { month: "long" });
    sub = yearText(start);
  } else {
    title = yearText(start);
    sub = current ? t`So far this year` : t`Jan - Dec`;
  }
  return { mode, start, end, current, last, title, sub };
}

/** The period `k` after (before, when negative) this one. */
export function stepPeriod(p: Period, k: number, now: number): Period {
  return periodAt(p.mode, shifted(p.mode, p.start, k), now);
}

/** The last moment the period reaches: its end, or now where it is still going (the latest the graph shows for it). */
export function reachOf(p: Period, now: number): number {
  return Math.min(p.end - 1, now);
}

/**
 * The words a period goes into a sentence with: "today", "this week", "the week of Oct 12", "in September", "in 2025". `now` decides where a
 * year is said ("in September 2025").
 */
export function whenWords(p: Period, now: number): string {
  if (p.mode === "day") {
    if (p.current) return t`today`;
    if (p.last) return t`yesterday`;
    const day = weekdayDay(p.start, now);
    return t`on ${day}`;
  }
  if (p.mode === "week") {
    if (p.current) return t`this week`;
    if (p.last) return t`last week`;
    const day = dayOf(p.start, now);
    return t`the week of ${day}`;
  }
  if (p.mode === "month") {
    if (p.current) return t`this month`;
    // the month's own name, with its year when it is not this year's
    const month = monthLabel(p.start, now);
    return t`in ${month}`;
  }
  if (p.current) return t`this year`;
  const year = yearText(p.start);
  return t`in ${year}`;
}
