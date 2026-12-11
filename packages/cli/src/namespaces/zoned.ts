// Wall-clock times in a named time zone, both ways: the instant a person's `2026-10-14T09:30` is in their zone, and how an instant reads there.
import { CommandError } from "../command.ts";

/** A wall-clock reading: what a person writes, and what a clock in their zone shows. */
export interface WallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const HALF_DAY = 43_200_000;

/** The zone's reader, or `invalid_flag_value` for a name the runtime doesn't know. */
export function zoneReader(zone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
  } catch (error) {
    throw new CommandError(
      { code: "invalid_flag_value", message: "--zone takes a time zone's IANA name.", hint: "Such as Europe/Lisbon, America/New_York or UTC." },
      { cause: error },
    );
  }
}

/** How `at` reads on a clock in the zone. */
export function wallTime(at: number, zone: Intl.DateTimeFormat): WallTime {
  const parts = new Map(zone.formatToParts(at).map((part) => [part.type, part.value]));
  const field = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.get(type));
  return { year: field("year"), month: field("month"), day: field("day"), hour: field("hour"), minute: field("minute") };
}

/**
 * The instant a clock in the zone shows `wall`. Twice a year a reading is missing or doubled: a missing one (the hour skipped in spring) is
 * taken an hour later, a doubled one (the hour repeated in autumn) as its first.
 */
export function instantOf(wall: WallTime, zone: Intl.DateTimeFormat): number {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  // The zone's offset is the gap between its reading and the instant. Taken half a day either side, it is the offset before and after any
  // change near the reading: each gives one candidate, and a reading that is neither fell in a skipped hour, read on the old offset.
  const offsetAt = (at: number): number => {
    const shown = wallTime(at, zone);
    return Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - Math.floor(at / 60_000) * 60_000;
  };
  const before = naive - offsetAt(naive - HALF_DAY);
  const after = naive - offsetAt(naive + HALF_DAY);
  const fits = [before, after].filter((at) => sameWall(wallTime(at, zone), wall));
  return fits.length > 0 ? Math.min(...fits) : before;
}

/** `Wed 14 Oct`, with the year when `withYear`. */
export function dayText(wall: Pick<WallTime, "year" | "month" | "day">, withYear: boolean): string {
  const weekday = WEEKDAYS[new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay()];
  return `${weekday} ${wall.day} ${MONTHS[wall.month - 1]}${withYear ? ` ${wall.year}` : ""}`;
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/**
 * `Monday 30 November 2026`: the weekday and the month in full and the year always. A date the model will say back to the person is handed over as
 * a resolved fact it copies; an abbreviation (`Mon 30 Nov`) it expands, and works out the weekday for itself, and a model that works a weekday out
 * gets it wrong (`Saturday 30 November` for a Monday).
 */
export function dayWords(wall: Pick<WallTime, "year" | "month" | "day">): string {
  const weekday = WEEKDAY_NAMES[new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay()];
  return `${weekday} ${wall.day} ${MONTH_NAMES[wall.month - 1]} ${wall.year}`;
}

export function clockText(wall: Pick<WallTime, "hour" | "minute">): string {
  return `${pad(wall.hour)}:${pad(wall.minute)}`;
}

/**
 * `10 am`, `9:30 am`, `6:05 pm`, `noon`, `12 am`: a time of day as a person says it, for the model to copy into a sentence. The twenty-four hour
 * `10:00` it was given before is a shape a reply could drop the end of ("at 10:"); a spoken time has no colon to stop at where the minutes are none.
 */
export function clockSpoken(wall: Pick<WallTime, "hour" | "minute">): string {
  if (wall.minute === 0 && wall.hour === 12) {
    return "noon";
  }
  const hour = wall.hour % 12 === 0 ? 12 : wall.hour % 12;
  return `${hour}${wall.minute === 0 ? "" : `:${pad(wall.minute)}`} ${wall.hour < 12 ? "am" : "pm"}`;
}

/** A `YYYY-MM-DD` day as a reading at its midnight, or undefined for one that isn't a real day. */
export function dayOf(text: string): WallTime | undefined {
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match === null ? undefined : realWall(Number(match[1]), Number(match[2]), Number(match[3]), 0, 0);
}

/** A `YYYY-MM-DDTHH:MM` reading, or undefined for one that isn't a real time. */
export function wallOf(text: string): WallTime | undefined {
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  return match === null ? undefined : realWall(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]));
}

/** The reading `days` later at the same time of day. */
export function addDays(wall: WallTime, days: number): WallTime {
  const moved = new Date(Date.UTC(wall.year, wall.month - 1, wall.day + days));
  return { ...wall, year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

function realWall(year: number, month: number, day: number, hour: number, minute: number): WallTime | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = year >= 1970 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60;
  return real ? { year, month, day, hour, minute } : undefined;
}

function sameWall(a: WallTime, b: WallTime): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
