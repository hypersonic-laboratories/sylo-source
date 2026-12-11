/**
 * What a `Brief` card works out before it draws: which sky a forecast gets, each kind's colour and glyph, the month's grid, the week's span, and the
 * dates in the person's language. Pure, no React and no React Native (node tests load it).
 */
import type { BriefCondition, BriefKind, UiBriefDate } from "@sylo/protocol/client/ui";

/** The sky a forecast is drawn with: the scene's own condition (it knows drizzle, showers and a downpour apart) and whether it is night. */
export type SkyScene = { condition: BriefCondition; night: boolean };

/** Rain this likely, or a rain hour this likely, is drawn as a downpour. */
export const DOWNPOUR_AT = 80;

/**
 * The sky for a condition: drizzle stays light, showers and rain turn to a downpour at a high chance (the day's, or the current hour's). Night is a
 * moon and stars, so it only changes a clear or partly cloudy sky; the rest of the weather is the same in the dark.
 */
export function skyOf(condition: BriefCondition, night: boolean, precip: number, hourPrecip = 0): SkyScene {
  const wet = Math.max(precip, hourPrecip) >= DOWNPOUR_AT;
  const scene: BriefCondition = condition === "showers" || condition === "rain" ? (wet ? "rain" : "showers") : condition;
  return { condition: scene, night: night && (condition === "clear" || condition === "partly") };
}

/** One kind's colour: a day's mark in the month's grid (./UiBrief.tsx), one that reads on dark glass. */
export const KINDS: Record<BriefKind, { tint: string }> = {
  package: { tint: "#4A93D6" },
  bill: { tint: "#E59A14" },
  waiting: { tint: "#8F63C9" },
  booking: { tint: "#E5603E" },
  calendar: { tint: "#2FA56F" },
  other: { tint: "#7C8DA6" },
  travel: { tint: "#3B9AC9" },
};

/** A temperature as the card shows it: whole degrees, never "-0". */
export function degrees(value: number): string {
  const whole = Math.round(value);
  return `${whole === 0 ? 0 : whole}°`;
}

type Ymd = { y: number; m: number; d: number };

/** A `YYYY-MM-DD` read as its parts; anything else is null, and the card draws nothing from it. */
export function parseDate(iso: string): Ymd | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const real = new Date(Date.UTC(y, m - 1, d));
  return real.getUTCFullYear() === y && real.getUTCMonth() === m - 1 && real.getUTCDate() === d ? { y, m, d } : null;
}

const atUtc = (iso: string) => {
  const p = parseDate(iso);
  return p === null ? null : new Date(Date.UTC(p.y, p.m - 1, p.d));
};

export const addDays = (iso: string, days: number): string => {
  const at = atUtc(iso);
  return at === null ? iso : new Date(at.getTime() + days * 86_400_000).toISOString().slice(0, 10);
};

/** The week a brief covers: seven days from its first. */
export const weekSpan = (first: string) => ({ first, last: addDays(first, 6) });

export type MonthGrid = {
  year: number;
  month: number;
  /** Day numbers in rows of seven, Sunday first; a number outside 1..count is a blank cell. */
  cells: number[];
  count: number;
  today: number;
};

/** The month a brief's date falls in, as a calendar grid. */
export function monthGrid(iso: string): MonthGrid | null {
  const p = parseDate(iso);
  if (p === null) return null;
  const lead = new Date(Date.UTC(p.y, p.m - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(p.y, p.m, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((lead + count) / 7) * 7 }, (_, i) => i - lead + 1);
  return { year: p.y, month: p.m, cells, count, today: p.d };
}

/** The kinds that fall on each day of the grid's month, in the order they were given, at most three a day (the dots a cell has room for). */
export function marksOf(dates: readonly UiBriefDate[], grid: MonthGrid): Map<number, BriefKind[]> {
  const marks = new Map<number, BriefKind[]>();
  for (const each of dates) {
    const p = parseDate(each.date);
    if (p === null || p.y !== grid.year || p.m !== grid.month) continue;
    const kinds = marks.get(p.d) ?? [];
    if (kinds.length < 3) marks.set(p.d, [...kinds, each.kind]);
  }
  return marks;
}

/** The dates still ahead, today's included, for the list under the grid. */
export const upcoming = (dates: readonly UiBriefDate[], today: string, shown = 5): UiBriefDate[] => dates.filter((each) => each.date >= today).slice(0, shown);

/** What a card's item says in one line for a screen reader. */
export const itemWords = (item: { title: string; detail?: string; time?: string }): string =>
  [item.title, item.detail, item.time].filter((part) => part).join(", ");

/** English is the source language, written the US way (as the rest of the app writes its dates); the others are their own. */
const tagOf = (locale: string) => (locale === "en" ? "en-US" : locale);

/** A date in the person's language; the date is a calendar day, so it is read in UTC and never shifts with the time zone. */
export function formatDate(iso: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  const at = atUtc(iso);
  return at === null ? iso : new Intl.DateTimeFormat(tagOf(locale), { ...options, timeZone: "UTC" }).format(at);
}

/** The seven weekday initials of a month grid, Sunday first. */
export function weekdayInitials(locale: string): string[] {
  return Array.from({ length: 7 }, (_, i) => formatDate(addDays("2023-01-01", i), locale, { weekday: "narrow" }));
}

/** Whether an hour of the strip ("6 pm", "18:00") is after dark, so its glyph is a moon; a label that reads as neither is day. */
export function isNightHour(label: string): boolean {
  const match = /^(\d{1,2})(?::\d{2})?\s*(am|pm)?$/i.exec(label.trim());
  if (!match) return false;
  const hour = (Number(match[1]) % 12) + (match[2]?.toLowerCase() === "pm" ? 12 : 0);
  const clock = match[2] === undefined ? Number(match[1]) : hour;
  return clock >= 18 || clock < 6;
}
