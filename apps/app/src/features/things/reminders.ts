/**
 * The person's reminders as the Tasks list's things (client protocol, rules 877 to 881): a line of their own words and the time it fires, which
 * only their Sylo sets and only they cancel from here. Pure: the list your Sylo sent in, the row's words out, so what a person reads is tested
 * without a screen.
 *
 * A reminder is one row in To Do, above the to-dos and below nothing else: soonest first, never in the person's own order (their order keys are
 * to-dos' and routines', rule 351). Its second line says when it fires in the zone its clock is read in: "Today 6:00 PM", "Tomorrow 9:00 AM",
 * "Wed 9:00 AM", "Mon Nov 3 9:00 AM", and for a repeat "Every day 9:00 AM", "Weekdays 9:00 AM", "Every Monday 9:00 AM"; a reminder whose zone is
 * not this device's says the place after it ("Today 6:00 PM · Tokyo"), so a trip never moves the hour unseen.
 */
import { t } from "@lingui/core/macro";
import type { ListedReminder, ReminderRepeat } from "@sylo/protocol/client/reminders";
import { REQUEST_TITLE } from "@sylo/protocol/client/requests";
import { soonest as soonestOf } from "@sylo/protocol/client/to-do";
import { requestWord } from "@/features/people/requests/request-words";
import { routineWords } from "../../core/routines/words";
import { i18n } from "../../i18n";
import type { Thing } from "./types";

/** A reminder's emoji: the mark of the row, as a to-do's 📝. */
export const REMINDER_EMOJI = "🔔";
/** What a reminder is called while your Sylo has sent none of its words (it holds no keys that open them), and what its page's state reads. */
export const reminderWord = (): string => t`Reminder`;
/** The act that takes one off the list. */
export const cancelReminder = (): string => t`Cancel reminder`;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A moment on the calendar and the clock of one zone. */
export type Wall = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };

const formatters = new Map<string, Intl.DateTimeFormat | null>();

/** The formatter for `zone` (undefined: this device's own); null for a name the engine does not know. */
function formatterFor(zone: string | undefined): Intl.DateTimeFormat | null {
  const key = zone ?? "";
  const known = formatters.get(key);
  if (known !== undefined) return known;
  let made: Intl.DateTimeFormat | null;
  try {
    // numbers only: the words of a month, a weekday and AM/PM are written here, so the engine's locale never changes them
    made = new Intl.DateTimeFormat("en-US", {
      ...(zone === undefined ? null : { timeZone: zone }),
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
  } catch {
    made = null;
  }
  formatters.set(key, made);
  return made;
}

/** The calendar day and clock time `at` falls on in `zone`; this device's own zone for a name the engine does not know. */
export function wallIn(at: number, zone: string | undefined): Wall {
  const parts = (formatterFor(zone) ?? formatterFor(undefined))?.formatToParts(new Date(at)) ?? [];
  const number = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const year = number("year");
  const month = number("month");
  const day = number("day");
  return { year, month, day, hour: number("hour") % 24, minute: number("minute"), weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** Whole calendar days from `a` to `b` (b − a). */
function daysBetween(a: Wall, b: Wall): number {
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);
}

/** A wall's day or time in the language on screen, other than English (which this file writes itself): the wall is read as the plain UTC date it spells. */
function wallWords(wall: Wall, options: Intl.DateTimeFormatOptions): string {
  return i18n.date(new Date(Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute)), { ...options, timeZone: "UTC" });
}

const english = () => i18n.locale === "en";

/** "6:00 PM": minutes always, as a time a reminder is set for is read exactly. */
function timeOf(wall: Wall): string {
  if (!english()) return wallWords(wall, { hour: "numeric", minute: "2-digit" });
  const hour = wall.hour % 12 === 0 ? 12 : wall.hour % 12;
  return `${hour}:${String(wall.minute).padStart(2, "0")} ${wall.hour < 12 ? "AM" : "PM"}`;
}

/** The city of an IANA name for a line of small print: "Asia/Tokyo" is "Tokyo", "America/Argentina/Buenos_Aires" is "Buenos Aires". */
export function placeOf(zone: string): string {
  const last = zone.split("/").at(-1) ?? zone;
  return last.replaceAll("_", " ");
}

/** This device's own zone, or undefined where it reports none. */
export function deviceZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** How a repeat reads before its time. A weekly one is on the weekday of its next time. */
function repeatWords(repeat: ReminderRepeat, wall: Wall): string {
  switch (repeat) {
    case "daily":
      return t`Every day`;
    case "weekdays":
      return t`Weekdays`;
    case "weekly": {
      const day = english() ? WEEKDAYS[wall.weekday] : wallWords(wall, { weekday: "long" });
      return t`Every ${day}`;
    }
  }
}

/**
 * When a reminder fires, in words, in its own zone. `home`: the zone this device reports for itself, so that a reminder kept in another one names
 * its place. The day words are by that zone's calendar: "Today" is the zone's today.
 */
export function reminderWhen(reminder: Pick<ListedReminder, "at" | "zone" | "repeat" | "schedule">, now: number, home: string | undefined): string {
  const wall = wallIn(reminder.at, reminder.zone);
  const time = timeOf(wall);
  const apart = home !== undefined && home !== reminder.zone ? ` · ${placeOf(reminder.zone)}` : "";
  // why the locale: the routine card's days and times are written in it; its joining words are the routines' own
  const locale = english() ? "en-US" : i18n.locale;
  // A schedule the three words do not say: several times a day, some weekdays, days of the month. It says its own times, "Every day, every 2 hours, 8:00 AM to 10:00 PM".
  const { schedule } = reminder;
  if (schedule !== undefined && (reminder.repeat === undefined || schedule.at.length > 1 || schedule.dates !== undefined)) {
    return `${routineWords({ tz: reminder.zone, ...schedule }, [], home, locale).brief}${apart}`;
  }
  if (reminder.repeat !== undefined) return `${repeatWords(reminder.repeat, wall)} ${time}${apart}`;
  const ahead = daysBetween(wallIn(now, reminder.zone), wall);
  const sameYear = wall.year === wallIn(now, reminder.zone).year;
  const day =
    ahead === 0
      ? t`Today`
      : ahead === 1
        ? t`Tomorrow`
        : ahead > 1 && ahead < 7
          ? english()
            ? WEEKDAYS[wall.weekday].slice(0, 3)
            : wallWords(wall, { weekday: "short" })
          : english()
            ? `${WEEKDAYS[wall.weekday].slice(0, 3)} ${MONTHS[wall.month - 1]} ${wall.day}${sameYear ? "" : `, ${wall.year}`}`
            : wallWords(wall, { weekday: "short", month: "short", day: "numeric", ...(sameYear ? null : { year: "numeric" }) });
  return `${day} ${time}${apart}`;
}

/** The reminders soonest first: the order the row list shows (your Sylo sends them so, and a tie keeps its id's order). */
export function soonest(reminders: readonly ListedReminder[]): ListedReminder[] {
  return soonestOf(reminders);
}

/** One reminder as a thing: a task still to come whose title is the person's words, else the fixed word, and whose line is when it fires. */
export function reminderThing(reminder: ListedReminder, now: number, home: string | undefined): Thing {
  return {
    id: reminder.id,
    title: reminder.text === REQUEST_TITLE ? requestWord() : (reminder.text ?? reminderWord()),
    state: "watching",
    emoji: REMINDER_EMOJI,
    line: reminderWhen(reminder, now, home),
    nextAt: reminder.at,
    reminder: {
      at: reminder.at,
      zone: reminder.zone,
      ...(reminder.repeat === undefined ? null : { repeat: reminder.repeat }),
    },
    ...(reminder.request === undefined ? null : { request: reminder.request }),
  };
}

/** The reminders as things, soonest first, without the ones the person has just cancelled here (their cancel shows at once). */
export function reminderThings(reminders: readonly ListedReminder[], cancelled: ReadonlySet<string>, now: number, home: string | undefined): Thing[] {
  return soonest(reminders)
    .filter((reminder) => !cancelled.has(reminder.id))
    .map((reminder) => reminderThing(reminder, now, home));
}

/** Whether a thing is a reminder. */
export function isReminder(thing: Pick<Thing, "reminder">): boolean {
  return thing.reminder !== undefined;
}
