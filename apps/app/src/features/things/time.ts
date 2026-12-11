/**
 * Clock helpers for Things. Every time on the screen is computed from the device clock
 * (compute, don't measure), so a watch's "checked 12:02 PM · next 6 PM" is consistent whenever you
 * look, and dates read the way people say them: "6 PM", "Today", "Yesterday",
 * "Tomorrow", "Mon", "Wed, Sep 24"; the year only when it isn't this year.
 *
 * English is plain functions (no Intl), so iOS, Android and web print the same words. Any other language reads through `i18n.date`, which writes the day the way
 * that language does ("10월 15일", "15 oct").
 */
import { t } from "@lingui/core/macro";
import { formatDate } from "@sylo/mepedia/infobox";

import { i18n } from "@/i18n";

import type { Cadence } from "./types";

// ───────────────────────────────────────── the clock

/** Dev only: an offset so headless shots match the simulator's frozen 9:41 status bar (`?at=9:41`). */
let devOffset = 0;

/** Now, as Things reads it (the device clock; in dev, optionally pinned by `?at=`). */
export function clockNow(): number {
  return Date.now() + devOffset;
}

/**
 * Dev: read the clock as if it were `h:mm` today ("9:41", "18:05"), or a given day and time
 * ("2026-10-06T9:41", "2026-10-06": 9:41 that day), so a weekday's agenda can be shot on any day.
 * Ignored in release builds.
 */
export function setDevClock(at: string | undefined) {
  if (!__DEV__ || !at) return;
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{1,2}):?(\d{2}))?$/.exec(at);
  const time = /^(\d{1,2}):?(\d{2})$/.exec(at);
  if (!day && !time) return;
  const target = new Date();
  if (day) target.setFullYear(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const [h, m] = day ? [day[4] ?? "9", day[5] ?? "41"] : [time![1], time![2]];
  target.setHours(Number(h), Number(m), 0, 0);
  devOffset = target.getTime() - Date.now();
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const english = () => i18n.locale === "en";

/** A weekday's name in the language on screen: "Mon" / "Monday" in English, "월" / "lunes" elsewhere. */
function weekdayIn(ms: number, style: "short" | "long"): string {
  if (english()) return (style === "short" ? WEEKDAYS : WEEKDAYS_LONG)[new Date(ms).getDay()];
  return i18n.date(ms, { weekday: style });
}

/** Midnight at the start of the day `ms` falls in (local time). */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A moment `days` from today at `hour:minute` (local). */
export function dayAt(now: number, days: number, hour: number, minute = 0): number {
  const d = new Date(startOfDay(now));
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

/** A time ahead, in words: "6 PM", "12:30 PM" (minutes only when they aren't :00; a no-break space before AM/PM). */
export function clock(ms: number): string {
  const d = new Date(ms);
  if (!english()) return i18n.date(ms, d.getMinutes() === 0 ? { hour: "numeric" } : { hour: "numeric", minute: "2-digit" });
  return d.getMinutes() === 0 ? `${hour12(d)} ${ampm(d)}` : stamp(ms);
}

/**
 * A moment that happened: always with minutes ("2:00 AM", "12:04 PM"), so a column of them lines
 * up and reads like a log (Messages and Mail never shorten a past time). `clock` is for times ahead.
 */
export function stamp(ms: number): string {
  if (!english()) return i18n.date(ms, { hour: "numeric", minute: "2-digit" });
  const d = new Date(ms);
  return `${hour12(d)}:${String(d.getMinutes()).padStart(2, "0")} ${ampm(d)}`;
}

const hour12 = (d: Date) => (d.getHours() % 12 === 0 ? 12 : d.getHours() % 12);
const ampm = (d: Date) => (d.getHours() < 12 ? "AM" : "PM");

/**
 * A day, month first, the one way the app writes it (`formatDate`): "Oct 15", and "Oct 15, 2025" when its year isn't the year `now` is in.
 * Every date in Mepedia and Things comes through here, so none reads day first or drops a year it needs.
 */
export function dayWords(ms: number, now: number): string {
  const d = new Date(ms);
  if (!english()) return i18n.date(ms, { ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }), month: "short", day: "numeric" });
  // a no-break space keeps the month with its day when a line wraps
  return formatDate({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }, now).replace(" ", "\u00A0");
}

/** Whole days between the two moments' calendar days (b − a). */
export function dayDiff(a: number, b: number): number {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY);
}

/** "Wed, Sep 24" (+ the year when it isn't this year: "Wed, Sep 24, 2025"). */
export function date(ms: number, now: number): string {
  if (!english()) {
    const withYear = new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
    return i18n.date(ms, { weekday: "short", ...withYear, month: "short", day: "numeric" });
  }
  return `${WEEKDAYS[new Date(ms).getDay()]}, ${dayWords(ms, now)}`;
}

/** A day heading for the timeline: "Today", "Yesterday", "Wed, Sep 24". */
export function dayLabel(ms: number, now: number): string {
  const diff = dayDiff(now, ms);
  if (diff === 0) return t`Today`;
  if (diff === -1) return t`Yesterday`;
  return date(ms, now);
}

/** The Tasks timeline's day label: "TODAY", "YESTERDAY", "OCT 3" (year only when it isn't this year). */
export function timelineDay(ms: number, now: number): string {
  const diff = dayDiff(now, ms);
  if (diff === 0) return t`Today`.toLocaleUpperCase(i18n.locale);
  if (diff === -1) return t`Yesterday`.toLocaleUpperCase(i18n.locale);
  const d = new Date(ms);
  if (!english()) return dayWords(ms, now).toLocaleUpperCase(i18n.locale);
  const year = d.getFullYear() !== new Date(now).getFullYear() ? ` ${d.getFullYear()}` : "";
  return `${MONTHS[d.getMonth()].toUpperCase()} ${d.getDate()}${year}`;
}

/** A month's heading inside a long section: "October", and the year when it isn't this year ("October 2025"). */
export function monthLabel(ms: number, now: number): string {
  const d = new Date(ms);
  if (!english()) return i18n.date(ms, d.getFullYear() === new Date(now).getFullYear() ? { month: "long" } : { month: "long", year: "numeric" });
  return d.getFullYear() === new Date(now).getFullYear() ? MONTHS_LONG[d.getMonth()] : `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * The short form for a row's trailing slot: a time today, a word for tomorrow/yesterday, a weekday
 * within the week, else "Oct 15".
 */
export function short(ms: number, now: number): string {
  const diff = dayDiff(now, ms);
  // a time today has happened (lines, looks, closings), so it keeps its minutes
  if (diff === 0) return stamp(ms);
  if (diff === 1) return t`Tomorrow`;
  if (diff === -1) return t`Yesterday`;
  if (Math.abs(diff) < 7) return weekdayIn(ms, "short");
  return dayWords(ms, now);
}

/** When something happened, for the timeline: "Today, 9:41 AM", "Yesterday, 4:05 PM", "Oct 15, 9:41 AM". */
export function moment(ms: number, now: number): string {
  const diff = dayDiff(now, ms);
  const time = stamp(ms);
  if (diff === 0) return t`Today, ${time}`;
  if (diff === -1) return t`Yesterday, ${time}`;
  const day = dayWords(ms, now);
  return `${day}, ${time}`;
}

/** "Tuesday" (for sentences in Sylo's voice). */
export function weekday(ms: number): string {
  return weekdayIn(ms, "long");
}

/** The next look, inside a meta line: "12 PM", "tomorrow, 8 AM", "Mon", "Nov 8". */
export function nextShort(ms: number, now: number): string {
  const diff = dayDiff(now, ms);
  if (diff === 0) return clock(ms);
  if (diff === 1) {
    const time = clock(ms);
    return t`tomorrow, ${time}`;
  }
  return short(ms, now);
}

/** In a sentence: "at 6 PM", "tomorrow at 9 AM", "on Monday at 8 AM", "on Oct 15". */
export function inSentence(ms: number, now: number): string {
  const diff = dayDiff(now, ms);
  const time = clock(ms);
  if (diff === 0) return t`at ${time}`;
  if (diff === 1) return t`tomorrow at ${time}`;
  if (diff > 1 && diff < 7) {
    const day = weekdayIn(ms, "long");
    return t`on ${day} at ${time}`;
  }
  const day = dayWords(ms, now);
  return t`on ${day}`;
}

/**
 * A cadence's looks around `now`: the most recent slot that has passed and the next one. Slots are
 * `anchor + k·every` hours from midnight; a look lands a couple of minutes after its slot (a real
 * check takes a moment), the next one is quoted on the hour.
 */
export function looks(c: Cadence, now: number): { last: number; next: number; recent: number[] } {
  const base = dayAt(now, -Math.ceil((c.every * Math.max(c.looks, 1)) / 24) - 1, c.anchor);
  const step = c.every * HOUR;
  const k = Math.floor((now - base) / step);
  let lastSlot = base + k * step;
  // why: a look is "done" a few minutes after its slot; right on the slot it hasn't happened yet
  if (now - lastSlot < 8 * MINUTE) lastSlot -= step;
  const nextSlot = lastSlot + step;
  const recent = Array.from({ length: Math.max(c.looks, 1) }, (_, i) => lastSlot - i * step + jitter(i));
  return { last: recent[0], next: nextSlot, recent };
}

/** A small seeded offset (minutes) per look, so the record reads like real checks. */
function jitter(i: number): number {
  return ((i * 7 + 2) % 6) * MINUTE + 2 * MINUTE;
}
