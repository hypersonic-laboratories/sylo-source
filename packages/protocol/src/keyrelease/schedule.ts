// A routine's schedule and its occurrences (docs/specs/key-release/v1.md, rules 8 to 12): what a device signs, when your Sylo asks for a
// release, and when the key-release Worker serves one. Your Sylo, the Worker and the apps share this module, so they name the same instants.

/** A routine intent's `schedule`, once `checkSchedule` took it. */
export interface Schedule {
  /** The IANA time zone, by a zone's or a link's name the runtime's database knows, as the device wrote it. */
  readonly tz: string;
  /** Local times of day in minutes after midnight, strictly increasing. */
  readonly at: readonly number[];
  /** Local ISO weekdays, Monday 1 to Sunday 7, strictly increasing; absent, every day. Never together with `dates`. */
  readonly days?: readonly number[];
  /**
   * Local days of the month, 1 to 31 strictly increasing, then `LAST_DATE` (-1, the month's last day) if at all; absent, no month rule. A day a
   * month does not have (the 31st of April) names no occurrence in it. Never together with `days`.
   */
  readonly dates?: readonly number[];
}

/** In `dates`, the last day of whichever month it is. */
export const LAST_DATE = -1;
/** The most days of the month a schedule names: the 31 and the last. */
export const MAX_DATES = 32;
/** How far apart two occurrences of a schedule with `dates` are at most, in days: the 31st alone, from March to May. */
export const DATES_GAP_DAYS = 62;

/** How early an occurrence may be asked for: the crypto objects spec's two minutes of skew. */
export const EARLY_MS = 120_000;
/** How late an occurrence may still be served, unless the next one begins first (provisional). */
export const LATE_MS = 21_600_000;
/** The most times of day a schedule names. */
export const MAX_TIMES = 48;
const MINUTES_PER_DAY = 1440;
const DAY_MS = 86_400_000;
/**
 * How far a zone's clock runs ahead of UTC at most, and behind it, each with an hour to spare (Kiribati's +14:00, Baker Island's -12:00): the
 * instant a wall-clock time names lies between the two, so a wall time bounds the instants a scan can find.
 */
const AHEAD_MS = 15 * 3_600_000;
const BEHIND_MS = 13 * 3_600_000;
/** The most zones whose formatter is kept: a person's routines name a few, and an object holds one person's. */
const MAX_FORMATTERS = 64;
// A letter first: the runtime also takes a UTC offset such as `+05`, which names no zone.
const ZONE = /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/;
const MEMBERS = new Set(["tz", "at", "days", "dates"]);

/** Codes the due check refuses with, in the order it checks for them (rule 12). */
export const dueErrorCodes = ["invalid_schedule", "not_an_occurrence", "not_due", "too_late"] as const;
export type DueErrorCode = (typeof dueErrorCodes)[number];

export type ScheduleResult = { readonly ok: true; readonly schedule: Schedule } | { readonly ok: false; readonly code: "invalid_schedule" };
export type DueResult = { readonly ok: true; readonly due: number; readonly until: number } | { readonly ok: false; readonly code: DueErrorCode };

/** Rule 8: exactly `tz`, `at` and optionally `days` or `dates` (not both), each within its row, the zone a zone's or a link's name this runtime knows. */
export function checkSchedule(value: unknown): ScheduleResult {
  const refused = { ok: false, code: "invalid_schedule" } as const;
  if (typeof value !== "object" || value === null || Array.isArray(value) || value instanceof Uint8Array) {
    return refused;
  }
  const members = value as Readonly<Record<string, unknown>>;
  const { tz, at, days, dates } = members;
  if (!Object.keys(members).every((name) => MEMBERS.has(name)) || typeof tz !== "string" || !ZONE.test(tz) || !knownZone(tz)) {
    return refused;
  }
  if (!isIncreasing(at, 1, MAX_TIMES, 0, MINUTES_PER_DAY - 1)) {
    return refused;
  }
  if ("days" in members && "dates" in members) {
    return refused;
  }
  if ("dates" in members) {
    return isDates(dates) ? { ok: true, schedule: { tz, at, dates } } : refused;
  }
  if (!("days" in members)) {
    return { ok: true, schedule: { tz, at } };
  }
  return isIncreasing(days, 1, 7, 1, 7) ? { ok: true, schedule: { tz, at, days } } : refused;
}

/** 1 to 32 integers: days 1 to 31 strictly increasing, then -1 (the last day) if it is there. */
function isDates(value: unknown): value is readonly number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_DATES) {
    return false;
  }
  const last = value[value.length - 1] === LAST_DATE;
  return isIncreasing(last ? value.slice(0, -1) : value, last ? 0 : 1, 31, 1, 31);
}

/**
 * The first `count` occurrences at or after `from` (rule 9), and with `until`, at or before it: every listed time on every listed day, resolved
 * in the zone. The scan looks only at the days that can hold one of them: it stops past `until`, or once a day can hold none earlier than
 * the `count` it holds.
 */
export function occurrences(schedule: Schedule, from: number, count: number, until: number = Number.POSITIVE_INFINITY): number[] {
  const clock = zoneClock(schedule.tz);
  const start = clock.date(from) - DAY_MS;
  const days = new Set(schedule.days ?? [1, 2, 3, 4, 5, 6, 7]);
  const dates = schedule.dates === undefined ? undefined : new Set(schedule.dates);
  const found = new Set<number>();
  const inRange = (time: number): boolean => time >= from && time <= until;
  // Each listed day holds at least one occurrence, and a week holds at least one listed day (two months, one listed date).
  const reach = dates === undefined ? 7 : DATES_GAP_DAYS;
  for (let index = 0; index < reach * count + 4; index += 1) {
    const day = start + index * DAY_MS;
    if (holdsNoneNeeded(day, until, [...found].filter(inRange), count)) {
      break;
    }
    const weekday = new Date(day).getUTCDay();
    if (dates === undefined ? days.has(weekday === 0 ? 7 : weekday) : isListedDate(dates, day)) {
      addDay(found, clock, day, schedule.at, from);
    }
  }
  return [...found]
    .filter(inRange)
    .sort((a, b) => a - b)
    .slice(0, count);
}

/** Whether the wall-clock day starting at `day` is one of `dates`: its day of the month, or the last of the month when `LAST_DATE` is listed. */
function isListedDate(dates: ReadonlySet<number>, day: number): boolean {
  return dates.has(new Date(day).getUTCDate()) || (dates.has(LAST_DATE) && new Date(day + DAY_MS).getUTCDate() === 1);
}

/** Adds the instants of the wall-clock day starting at `day` at the times `at`, but those that must come before `from`. */
function addDay(found: Set<number>, clock: ZoneClock, day: number, at: readonly number[], from: number): void {
  for (const minutes of at) {
    const wall = day + minutes * 60_000;
    if (wall + BEHIND_MS >= from) {
      found.add(clock.instant(wall));
    }
  }
}

/** Whether the wall-clock day starting at `day`, and every later one, can hold no occurrence at or before `until` or before the `count` held. */
function holdsNoneNeeded(day: number, until: number, held: number[], count: number): boolean {
  const earliest = day - AHEAD_MS;
  if (earliest > until) {
    return true;
  }
  return held.length >= count && earliest > (held.sort((a, b) => a - b)[count - 1] ?? 0);
}

/** Rule 12: whether the Worker serves `occurrence` at `now`, for a root whose schedule and `nbf` these are, given when its storage began. */
export function dueCheck(input: {
  readonly schedule: unknown;
  readonly nbf: number;
  readonly since: number;
  readonly occurrence: number;
  readonly now: number;
}): DueResult {
  const checked = checkSchedule(input.schedule);
  if (!checked.ok) {
    return checked;
  }
  const { occurrence, now } = input;
  const [first] = occurrences(checked.schedule, occurrence, 1);
  if (first !== occurrence || occurrence < input.nbf) {
    return { ok: false, code: "not_an_occurrence" };
  }
  if (now < occurrence - EARLY_MS) {
    return { ok: false, code: "not_due" };
  }
  const [next] = occurrences(checked.schedule, occurrence + 1, 1);
  const until = Math.min(next ?? Number.POSITIVE_INFINITY, occurrence + LATE_MS);
  if (now >= until || occurrence < input.since) {
    return { ok: false, code: "too_late" };
  }
  return { ok: true, due: occurrence, until };
}

function isIncreasing(value: unknown, minItems: number, maxItems: number, low: number, high: number): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length >= minItems &&
    value.length <= maxItems &&
    value.every((item, index) => Number.isInteger(item) && item >= low && item <= high && (index === 0 || item > value[index - 1]))
  );
}

// A name the runtime computes times in, a link's or a zone's in any case, as ECMA-402 takes them. Never compared with the runtime's own spelling,
// which differs between databases: ICU answers Asia/Kolkata with Asia/Calcutta and Etc/UTC with UTC, where a phone reports the name it was given.
function knownZone(tz: string): boolean {
  try {
    return typeof new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone === "string";
  } catch {
    return false;
  }
}

// One formatter for each zone, made once: making one costs more than formatting many instants with it. A zone's name is public, from a
// schedule kept in the clear, and the formatter holds nothing else.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(tz: string): Intl.DateTimeFormat {
  let format = formatters.get(tz);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    if (formatters.size >= MAX_FORMATTERS) {
      formatters.clear();
    }
    formatters.set(tz, format);
  }
  return format;
}

type ZoneClock = ReturnType<typeof zoneClock>;

/** A zone's clock: the local date of an instant, and the instant a wall-clock time names (rule 9). Wall times are written as UTC times. */
function zoneClock(tz: string) {
  const format = formatterOf(tz);
  const wallOf = (instant: number): number => {
    const parts = Object.fromEntries(format.formatToParts(new Date(instant)).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(parts.year ?? 0, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
  };
  // A scan asks the offset a day after one day's time and a day before the next-but-one's at the same instant: each is formatted once.
  const offsets = new Map<number, number>();
  const offset = (instant: number): number => {
    let known = offsets.get(instant);
    if (known === undefined) {
      known = wallOf(instant) - Math.floor(instant / 1000) * 1000;
      offsets.set(instant, known);
    }
    return known;
  };
  return {
    date(instant: number): number {
      return Math.floor(wallOf(instant) / DAY_MS) * DAY_MS;
    },
    // A time that occurs twice is the earlier; one in a gap takes the offset in force just before it, as Temporal's `compatible` does.
    instant(wall: number): number {
      const before = offset(wall - DAY_MS);
      const after = offset(wall + DAY_MS);
      // The same offset either side: the one candidate is the answer whether or not it checks, so it isn't checked.
      if (before === after) {
        return wall - before;
      }
      const candidates = [wall - before, wall - after].filter((time) => offset(time) === wall - time);
      return candidates.length > 0 ? Math.min(...candidates) : wall - before;
    },
  };
}
