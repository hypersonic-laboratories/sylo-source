// How an app's schedule entry maps to the schedule a routine intent signs. The device signs it from the hash-verified manifest and the edge rebuilds it from the installed one,
// so both take this one function.
import type { AppManifest } from "./manifest.ts";

export type ScheduleEntry = NonNullable<NonNullable<AppManifest["app"]["server"]>["schedule"]>[number];

/** The shape of a routine intent's schedule (the same fields as the commands context's `RoutineSchedule`). */
export interface SignedSchedule {
  tz: string;
  at: number[];
  days?: number[];
}

export const EVERY_MINUTES = {
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "2h": 120,
  "3h": 180,
  "4h": 240,
  "6h": 360,
  "8h": 480,
  "12h": 720,
  "24h": 1440,
} as const;
/** Key release allows at most 48 times a day in one routine intent, so an interval under 30 minutes has no signed form. */
export const SIGNED_MIN_MINUTES = 30;

/** The interval of an `every` entry in minutes; undefined for an `at` entry. */
export function intervalMinutes(entry: ScheduleEntry): number | undefined {
  return "every" in entry ? EVERY_MINUTES[entry.every] : undefined;
}

export const clockMinutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/**
 * The schedule a routine intent signs for an entry: every multiple of the interval from 00:00 for `every`, the given times and weekdays for `at`. Undefined where there is none (a
 * `15m` entry), which then runs only while a connection is open.
 */
export function routineTimes(entry: ScheduleEntry, tz: string): SignedSchedule | undefined {
  if ("at" in entry) {
    const at = [...new Set(entry.at.map(clockMinutes))].sort((a, b) => a - b);
    const days = entry.days === undefined ? undefined : [...new Set(entry.days)].sort((a, b) => a - b);
    return { tz, at, ...(days === undefined ? {} : { days }) };
  }
  const every = EVERY_MINUTES[entry.every];
  if (every < SIGNED_MIN_MINUTES) {
    return undefined;
  }
  return { tz, at: Array.from({ length: Math.floor(1440 / every) }, (_, n) => n * every) };
}

/** Whether a routine signed with `signed` runs at exactly an entry's times and days: an app may run one function on several entries, so its name alone does not say which. */
export function runsAt(
  entry: ScheduleEntry,
  signed: { readonly tz: string; readonly at: readonly number[]; readonly days?: readonly number[] | undefined },
): boolean {
  const times = routineTimes(entry, signed.tz);
  return times !== undefined && JSON.stringify([times.at, times.days ?? null]) === JSON.stringify([signed.at, signed.days ?? null]);
}

/** The weekdays as `entryWhen` writes them, Monday first. */
export const DAY_CODES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/**
 * When an entry runs, as an update's `run` add says it in `to`: "every 6h", "at 08:00, 12:00" or "at 08:00 on Mon, Fri". The pod writes it and the device compares its own with it
 * before it signs, so both take this one function.
 */
export function entryWhen(entry: ScheduleEntry): string {
  if (!("at" in entry)) {
    return `every ${entry.every}`;
  }
  const days = [...new Set(entry.days ?? [])].sort((a, b) => a - b).map((day) => DAY_CODES[day - 1]);
  return `at ${entry.at.join(", ")}${days.length === 0 ? "" : ` on ${days.join(", ")}`}`;
}
