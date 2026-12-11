// The Journal's calendar (client protocol, rule 1047): the day, week, month and year a summary is made for, in the person's own time zone. A period is
// named by a key: a day `YYYY-MM-DD`, a week by its Monday, a month `YYYY-MM`, a year `YYYY`. Weeks run Monday to Sunday. Everything here is
// arithmetic on calendar days, never on instants, so a time zone's clock change (the 23- and 25-hour days) can't move a boundary: the zone is used
// once, to say which day an instant falls on (`dayOf`, the caller's), and a day is closed once it has been over for the quiet window.
import { isPeriodKey, type PeriodKind } from "@sylo/protocol/client/journal-items";

export type { PeriodKind };

export interface PeriodRef {
  readonly kind: PeriodKind;
  readonly key: string;
}

const DAY_MS = 86_400_000;

/** How long a day must have been over before it is closed and summarized: the quiet window, so a unit that goes quiet after midnight still lands in its day. */
export const DAY_CLOSE_QUIET_MS = 30 * 60_000;

/** The number of days from 1970-01-01 to `day`, for arithmetic. */
export function dayNumber(day: string): number {
  return Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

/** The calendar day that many days from 1970-01-01. */
export function dayFromNumber(number: number): string {
  return new Date(number * DAY_MS).toISOString().slice(0, 10);
}

/** `day` moved by `by` calendar days. */
export function shiftDay(day: string, by: number): string {
  return dayFromNumber(dayNumber(day) + by);
}

/** The Monday of the week `day` falls in. */
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return shiftDay(day, -((weekday + 6) % 7));
}

/** The key of the `kind` of period `day` falls in. */
export function periodOf(kind: PeriodKind, day: string): PeriodRef {
  switch (kind) {
    case "day":
      return { kind, key: day };
    case "week":
      return { kind, key: weekStart(day) };
    case "month":
      return { kind, key: day.slice(0, 7) };
    case "year":
      return { kind, key: day.slice(0, 4) };
  }
}

/** The week, month and year `day` falls in, narrowest first: the periods a late item for the day makes stale (with the day itself first). */
export function coveringPeriods(day: string): PeriodRef[] {
  return (["day", "week", "month", "year"] as const).map((kind) => periodOf(kind, day));
}

/** The first and last day of a period, inclusive. */
export function spanOf(kind: PeriodKind, key: string): { readonly from: string; readonly to: string } {
  switch (kind) {
    case "day":
      return { from: key, to: key };
    case "week":
      return { from: key, to: shiftDay(key, 6) };
    case "month": {
      const [year, month] = key.split("-").map(Number) as [number, number];
      const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return { from: `${key}-01`, to: `${key}-${String(last).padStart(2, "0")}` };
    }
    case "year":
      return { from: `${key}-01-01`, to: `${key}-12-31` };
  }
}

/** Whether `kind`'s `key` names a period this module can work with. */
export function isPeriod(kind: PeriodKind, key: string): boolean {
  return isPeriodKey(kind, key);
}

/**
 * The next span down, as a period is listed: a week's seven days, a month's weeks (the ones that overlap it, so the first and last may reach into
 * the months either side), a year's twelve months. A day has none. Oldest first.
 */
export function partsOf(kind: PeriodKind, key: string): PeriodRef[] {
  const { from, to } = spanOf(kind, key);
  switch (kind) {
    case "day":
      return [];
    case "week":
      return Array.from({ length: 7 }, (_, index) => ({ kind: "day" as const, key: shiftDay(from, index) }));
    case "month": {
      const parts: PeriodRef[] = [];
      for (let monday = weekStart(from); monday <= to; monday = shiftDay(monday, 7)) {
        parts.push({ kind: "week", key: monday });
      }
      return parts;
    }
    case "year":
      return Array.from({ length: 12 }, (_, index) => ({ kind: "month" as const, key: `${key}-${String(index + 1).padStart(2, "0")}` }));
  }
}

/**
 * What a summary of a period is made from (rule 1047): a week from its days, a month from the weeks that lie wholly inside it plus the days of the
 * partial weeks at its edges, a year from its months. Oldest first. A day is made from its items, so it has none.
 */
export function inputsOf(kind: PeriodKind, key: string): PeriodRef[] {
  if (kind !== "month") {
    return partsOf(kind, key);
  }
  const { from, to } = spanOf(kind, key);
  const inputs: PeriodRef[] = [];
  for (let day = from; day <= to; ) {
    const monday = weekStart(day);
    const sunday = shiftDay(monday, 6);
    if (monday >= from && sunday <= to) {
      inputs.push({ kind: "week", key: monday });
      day = shiftDay(sunday, 1);
    } else {
      inputs.push({ kind: "day", key: day });
      day = shiftDay(day, 1);
    }
  }
  return inputs;
}

/** The newest day that is closed when `nowDay` is the person's day at `now - DAY_CLOSE_QUIET_MS`: the day before it. */
export function lastClosedDay(dayAtQuietEdge: string): string {
  return shiftDay(dayAtQuietEdge, -1);
}

/** Whether a period is over, given the newest closed day. */
export function isClosed(kind: PeriodKind, key: string, closedThrough: string): boolean {
  return spanOf(kind, key).to <= closedThrough;
}

/** The look-back the "ensure closed" check keeps to: yesterday's catch-up, the last three weeks, the last two months and last year. */
export const LOOKBACK = { days: 14, weeks: 3, months: 2, years: 1 } as const;

export interface DueInput {
  /** The newest closed day. */
  readonly closedThrough: string;
  /** How many items fall in the span: from the clear columns, no key. */
  readonly count: (from: string, to: string) => number;
  /** Whether a summary of the period is kept and whether it is stale: from the clear columns, no key. */
  readonly kept: (kind: PeriodKind, key: string) => { readonly stale: boolean } | undefined;
}

/**
 * The periods that should have a summary and have none (or a stale one), by key reads alone (rule 1047): the closed days of the last two weeks that
 * held items, then the last closed weeks, months and years. Bottom-up, oldest first within a kind, so a parent is made after its parts. A period with no item
 * is never due.
 */
export function periodsDue(input: DueInput): PeriodRef[] {
  const due: PeriodRef[] = [];
  const consider = (kind: PeriodKind, key: string): void => {
    const { from, to } = spanOf(kind, key);
    if (to > input.closedThrough || input.count(from, to) === 0) {
      return;
    }
    const kept = input.kept(kind, key);
    if (kept === undefined || kept.stale) {
      due.push({ kind, key });
    }
  };
  for (let back = LOOKBACK.days - 1; back >= 0; back -= 1) {
    consider("day", shiftDay(input.closedThrough, -back));
  }
  // The latest `count` periods of a kind that are over, oldest first: the one the closed day falls in is skipped while it is still going.
  const latestClosed = (kind: "week" | "month" | "year", count: number): string[] => {
    const found: string[] = [];
    let day = input.closedThrough;
    while (found.length < count) {
      const ref = periodOf(kind, day);
      if (isClosed(kind, ref.key, input.closedThrough)) {
        found.push(ref.key);
      }
      day = shiftDay(spanOf(kind, ref.key).from, -1);
    }
    return found.reverse();
  };
  for (const key of latestClosed("week", LOOKBACK.weeks)) {
    consider("week", key);
  }
  for (const key of latestClosed("month", LOOKBACK.months)) {
    consider("month", key);
  }
  for (const key of latestClosed("year", LOOKBACK.years)) {
    consider("year", key);
  }
  return due;
}
