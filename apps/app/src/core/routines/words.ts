// What a routine card says, written on this device from the schedule and the scopes alone (client protocol, rule 113): when it runs, in the
// person's own time zone and the way their device writes times and days, what it may read in their words, how it tells them, that it runs while
// their devices sleep until they stop it, for at most 400 days, and the first time, who holds its keys. Never from anything else your Sylo sent:
// the one word of your Sylo's a card shows is its title (rule 873), which the screen sets apart.
import { i18n } from "@lingui/core";
import { plural, selectOrdinal, t } from "@lingui/core/macro";
import type { Schedule } from "@sylo/protocol/client/frames";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";

export interface RoutineWords {
  /** The days and times together, such as "Weekdays at 07:00". */
  readonly when: string;
  /** The same said briefly for a list: a schedule of many times reads as its pattern ("Every day, every 2 hours, 10:06 AM to 8:06 PM"); few times read as `when`. */
  readonly brief: string;
  /** The days: "Every day", "Weekdays", "Weekends" or the days named. */
  readonly days: string;
  /** What follows the days in `brief`: "at 7:30 AM", or the pattern of many times ("every 2 hours, 10:06 AM to 8:06 PM"). */
  readonly rest: string;
  /** Each time of day, as HH:MM. */
  readonly times: readonly string[];
  /** The time zone the times are in, by its IANA name. */
  readonly zone: string;
  /** That zone as a person says it: its city ("Los Angeles"), or "UTC". */
  readonly zoneName: string;
  /** Whether that's this device's own zone: a card in another one says so plainly. */
  readonly isDeviceZone: boolean;
  /** Each part of the person's data it may read, in their words, in the card's order. */
  readonly reads: readonly string[];
  /** How it tells the person what it found. */
  readonly tells: string;
  /** How long it lasts and who stops it. */
  readonly lasts: string;
}

/** The parts of the person's data a routine may read (client protocol, rule 111), in their words. */
function scopeWords(scope: string): string {
  switch (scope) {
    case "core":
      return t`Your notes, and what it should look for`;
    case "conversation":
      return t`Your chat`;
    case "connectors":
      return t`Your connected accounts, such as your email`;
    case "files":
      return t`Your files`;
    case "profile":
      return t`Your browser's sign-ins`;
    default:
      return t`Another part of your data`;
  }
}

export function tellsWords(): string {
  return t`Writes to you here, in this chat, when it has something for you.`;
}

/** How long a routine lasts, as the card's row says it: until it is stopped, and never past 400 days. */
export function lastsRow(): string {
  return t`Until you stop it, 400 days at most`;
}

/** What the person reads the first time they sign a routine: who holds its keys while their devices sleep. */
export function firstRoutineNote(): string {
  return t`To run while your devices sleep, this device hands the routine's keys to a separate key-release service, sealed so only that service can open them, and only at these times. Your Unlock Log shows each time.`;
}

/** The card's words, from its schedule and scopes; `zoneHere` is the zone this device reports for itself, `locale` the language its times and days are written in (this device's own when absent). */
export function routineWords(schedule: Schedule, scopes: readonly string[], zoneHere: string | undefined, locale?: string): RoutineWords {
  const times = schedule.at.map((minutes) => clockTime(minutes, locale));
  const listedTimes = listed(times);
  const days = schedule.dates === undefined ? dayWords(schedule.days, locale) : monthWords(schedule.dates);
  return {
    when: t`${days} at ${listedTimes}`,
    brief: briefWhen(days, schedule.at, times),
    days,
    rest: briefRest(schedule.at, times),
    times,
    zone: schedule.tz,
    zoneName: zoneLabel(schedule.tz, locale),
    isDeviceZone: zoneHere === schedule.tz,
    reads: scopes.map(scopeWords),
    tells: tellsWords(),
    lasts: t`Runs on its own, even while your devices sleep, until you stop it. At most 400 days.`,
  };
}

/** More times than this in a day are said as a pattern in a list, never one by one. */
const MOST_LISTED = 3;

/**
 * The days and times for a list's row: up to three times as they are, and more as their pattern, so a routine that looks every two hours does not fill a row
 * with six times (its page lists each one to change): evenly spaced ones by the gap, any others by how many.
 */
function briefWhen(days: string, at: readonly number[], times: readonly string[]): string {
  const rest = briefRest(at, times);
  return at.length <= MOST_LISTED ? t`${days} ${rest}` : t`${days}, ${rest}`;
}

/** What follows the days in a list's row: "at 7:00 AM and 9:00 AM", or the pattern of many times. */
function briefRest(at: readonly number[], times: readonly string[]): string {
  const first = times[0];
  const last = times.at(-1);
  if (at.length <= MOST_LISTED || first === undefined || last === undefined) {
    const listedTimes = listed(times);
    return t`at ${listedTimes}`;
  }
  const gap = (at[1] ?? 0) - (at[0] ?? 0);
  const even = gap > 0 && at.every((minutes, index) => index === 0 || minutes - (at[index - 1] ?? 0) === gap);
  const count = at.length;
  const pattern = even ? every(gap) : t`${count} times`;
  return t`${pattern}, ${first} to ${last}`;
}

/** An even gap between times, said as a person would: "every hour", "every 2 hours", "every 45 minutes". */
function every(gap: number): string {
  if (gap % 60 === 0) {
    return plural(gap / 60, { one: "every hour", other: "every # hours" });
  }
  return plural(gap, { one: "every minute", other: "every # minutes" });
}

/** The zone this device reports for itself (key release spec, rule 8), or undefined where it reports none. */
export function deviceZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** A time as the person reads it on this device: its weekday, date and time of day, without seconds. */
export function momentWords(at: number): string {
  return i18n.date(at, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** A zone as a person says it: the city its IANA name ends in, "America/Los_Angeles" as "Los Angeles"; "UTC" stays. */
export function zoneName(zone: string): string {
  const city = zone.split("/").at(-1)?.replaceAll("_", " ");
  return city === undefined || city === "" ? zone : city;
}

/**
 * A zone as the person reads it on a clock: its name in their language ("Japan Standard Time", "Pacific Daylight Time", "日本標準時"), so a
 * person away from home can check it is theirs; the city when this runtime can't name it.
 */
export function zoneLabel(zone: string, locale: string | undefined, at: number = Date.now()): string {
  try {
    const named = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "long" }).formatToParts(at).find((part) => part.type === "timeZoneName");
    if (named !== undefined && named.value !== "") {
      return named.value;
    }
  } catch {
    // a runtime without the zone's name: the city says it
  }
  return zoneName(zone);
}

/** A day's name in the language of this device, from its number (1 Monday to 7 Sunday). */
function dayName(day: number, locale: string | undefined): string {
  // 2024-01-01 was a Monday
  const moment = new Date(Date.UTC(2024, 0, day));
  const options = { weekday: "long", timeZone: "UTC" } as const;
  const name = locale === undefined ? i18n.date(moment, options) : moment.toLocaleDateString(locale, options);
  return name === "Invalid Date" ? t`Day ${day}` : name;
}

/** Days of the month as the card says them: "Monthly on the 1st", "Monthly on the 1st and 15th", "Monthly on the last day". */
export function monthWords(dates: readonly number[]): string {
  const named = [...dates.filter((date) => date !== -1).map(dayOfMonth), ...(dates.includes(-1) ? [t`the last day`] : [])];
  const list = listed(named);
  return t`Monthly on ${list}`;
}

/** 1 as "the 1st", 22 as "the 22nd", 13 as "the 13th"; other languages write the number alone with their own article or counter. */
function dayOfMonth(date: number): string {
  return selectOrdinal(date, { one: "the #st", two: "the #nd", few: "the #rd", other: "the #th" });
}

function dayWords(days: readonly number[] | undefined, locale: string | undefined): string {
  if (days === undefined || days.length === 7) {
    return t`Every day`;
  }
  const key = days.join(",");
  if (key === "1,2,3,4,5") {
    return t`Weekdays`;
  }
  if (key === "6,7") {
    return t`Weekends`;
  }
  return listed(days.map((day) => dayName(day, locale)));
}

/** A time of day as this device's language writes it, "9:00 AM" or "09:00": the schedule's minutes of the day, not a moment in any zone. */
/** A time of day, `minutes` after midnight, as the device writes it ("8:00 AM", "08:00"). */
export function clockTime(minutes: number, locale: string | undefined): string {
  const moment = new Date(Date.UTC(2024, 0, 1, Math.floor(minutes / 60), minutes % 60));
  const options = { hour: "numeric", minute: "2-digit", timeZone: "UTC" } as const;
  const text = locale === undefined ? i18n.date(moment, options) : moment.toLocaleTimeString(locale, options);
  return text === "Invalid Date" ? `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}` : text;
}

/** "a", "a and b", "a, b and c". */
function listed(items: readonly string[]): string {
  if (items.length <= 1) {
    return items.join("");
  }
  const rest = items.slice(0, -1).join(", ");
  const last = items.at(-1) ?? "";
  return t`${rest} and ${last}`;
}

/** What each command a routine may be allowed does, in the person's words; one this build doesn't know is shown by its command. */
function commandWords(command: string): string {
  switch (command) {
    case "mail send":
      return t`send email`;
    case "calendar add":
      return t`add events to your calendar`;
    case "calendar change":
      return t`change events in your calendar`;
    case "test send":
      return t`send a test message, which reaches no one`;
    default:
      return t`run sylo ${command}`;
  }
}

/** The words of an app action an allowance names: its tool by name, or what it deletes. */
function appWords(allowance: RoutineAllowance): string {
  if (allowance.kind === "delete") {
    const what = allowance.what ?? t`items`;
    return t`delete ${what}`;
  }
  const tool = allowance.tool ?? t`a tool`;
  return t`use ${tool}`;
}

/**
 * A line for each allowance a routine card carries (client protocol, rule 794), written here from the allowance alone: what it may do,
 * whom it may reach, the values it must keep, and how many a run and a day, such as "Can send email to ana@example.com, up to 1 a run and 2 a
 * day". `accountLabel` names a connected account by its label where this device can read one.
 */
export function allowanceLines(allowances: readonly RoutineAllowance[], accountLabel: (connection: string) => string | undefined = () => undefined): string[] {
  return allowances.map((allowance) => {
    const what = allowance.command === "app act" ? appWords(allowance) : commandWords(allowance.command);
    const reach = allowance.to === undefined ? undefined : listed(allowance.to);
    const values = allowance.fields === undefined ? undefined : listed(allowance.fields.map((field) => `${field.name} ${String(field.value)}`));
    const label = accountLabel(allowance.connection);
    const to = reach === undefined ? "" : ` ${t`to ${reach}`}`;
    const fields = values === undefined ? "" : ` ${t`with ${values}`}`;
    const inApp = allowance.command === "app act" ? ` ${t`in an app you connected`}` : "";
    const account = label === undefined ? inApp : `, ${t`from ${label}`}`;
    const body = `${what}${to}${fields}${account}`;
    const { perRun, perDay } = allowance;
    const line = t`Can ${body}, up to ${perRun} a run and ${perDay} a day`;
    return line;
  });
}

/** What the card says beneath the allowances: they are all it does without asking. */
export function allowNote(): string {
  return t`It does only these without asking you. Anything else it wants to do, it asks you first.`;
}
/** What a card whose allowances this device can't read says: it signs nothing for it. */
export function allowUnreadable(): string {
  return t`This device can't read what this routine could do without asking, so it can't sign it here.`;
}
/** What a card says while this device reads its allowances. */
export function allowReading(): string {
  return t`Reading what it could do without asking…`;
}
