// `sylo remind`: a line of the person's own words shown to them at a time, once or repeating (docs/specs/commands/v1.md, rule 195; the client
// protocol, rules 877 to 881). It runs no model turn and no command, reads nothing and reaches nobody, so it needs no signature: the person's
// devices get a notification at the time and the line appears in the chat. Anything beyond telling the person themselves is a routine.
// Setting, changing and cancelling are for a turn of the person's own, as the to-do list is.
import {
  cleanReminderText,
  FIRED_KEPT_MS,
  MAX_REMINDER_TEXT,
  MAX_REMINDERS,
  REMINDER_ID,
  REMINDER_ZONE,
  type ReminderRepeat,
  reminderRepeats,
} from "@sylo/protocol/client/reminders";
import { checkSchedule, occurrences } from "@sylo/protocol/keyrelease/schedule";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { FiredReminderLine, ReminderBook, ReminderChanged, ReminderEdit, ReminderLine, ReminderSchedule, SyloContext } from "../context.ts";
import { plainTitleDashes } from "../title.ts";
import { clockWords, DATES_FLAG, DAYS_FLAG, datesOf, dateWords, everyDayWords, MAX_TIMES, minutesOf, weekdaysOf } from "./schedule.ts";
import { addDays, clockSpoken, dayOf, dayWords, instantOf, type WallTime, wallOf, wallTime, zoneReader } from "./zoned.ts";

/** How far ahead a first time may be: a year and a day, so a date next year at this hour is allowed. */
export const REMINDER_HORIZON_MS = 366 * 86_400_000;
const REPEAT_WORDS: Readonly<Record<ReminderRepeat, string>> = Object.freeze({ daily: "every day", weekdays: "every weekday", weekly: "every week" });

/** How long `sylo remind list` shows a fired one-time reminder, in hours. */
const FIRED_HOURS = FIRED_KEPT_MS / 3_600_000;

function book(call: Call<SyloContext>): ReminderBook {
  const reminders = call.ctx.reminders;
  if (reminders === undefined) {
    throw new CommandError({
      code: "unavailable",
      message: "Reminders aren't open to you here: only the chat reply that answers the person sets one, not a task or a routine's run.",
      hint: "Tell them it wasn't set from here and that asking in the chat sets it; never say reminders can't be set. Or keep it as a to-do if they want it written down.",
    });
  }
  return reminders;
}

/**
 * `Thursday 24 October 2026 at 6 pm (Europe/Lisbon)`: the day resolved on the reminder's own clock, weekday and all, and the time as a person says it,
 * for the model to say as written and never to work out (a model that works a weekday out names a wrong one: the foundation of the wrong weekday in
 * "last day of the month"; a clock shape it is given as `18:00` it may cut short).
 */
function whenText(at: number, zoneName: string): string {
  const wall = wallTime(at, zoneReader(zoneName));
  return `${dayWords(wall)} at ${clockSpoken(wall)} (${zoneName})`;
}

/** The days half of a repeat: the dates of the month, the weekdays, or every day. */
function daysWords(schedule: ReminderSchedule): string {
  if (schedule.dates !== undefined) {
    return dateWords(schedule.dates);
  }
  return schedule.days === undefined ? "every day" : everyDayWords(schedule.days);
}

/** A reminder's repeat as a person says it, from its schedule: `every weekday`, `every Monday and Thursday`, `on the 1st of every month`, with its times when it has several. */
export function repeatWords(schedule: ReminderSchedule): string {
  const days = daysWords(schedule);
  if (schedule.at.length === 1) {
    return days;
  }
  const times = timesWords(schedule.at);
  if (times.startsWith("at ")) {
    return `${days} ${times}`;
  }
  // "every 2 hours from 8:00 AM to 8:00 PM" already says every day; on other days it follows them.
  return days === "every day" && times.startsWith("every ") ? times : `${days}, ${times}`;
}

/** Several times of a day: listed up to four, else as the even gap they keep ("every 2 hours from 8:00 AM to 8:00 PM") or their number. */
function timesWords(at: readonly number[]): string {
  if (at.length <= 4) {
    return `at ${at
      .map(clockWords)
      .join(", ")
      .replace(/, ([^,]*)$/, " and $1")}`;
  }
  const gap = (at[1] ?? 0) - (at[0] ?? 0);
  const even = gap > 0 && at.every((minutes, index) => index === 0 || minutes - (at[index - 1] ?? 0) === gap);
  const span = `from ${clockWords(at[0] ?? 0)} to ${clockWords(at.at(-1) ?? 0)}`;
  if (!even) {
    return `${at.length} times a day ${span}`;
  }
  return `${gapWords(gap)} ${span}`;
}

/** An even gap between times in words: every hour, every 2 hours, every 90 minutes. */
function gapWords(gap: number): string {
  if (gap === 60) {
    return "every hour";
  }
  return gap % 60 === 0 ? `every ${gap / 60} hours` : `every ${gap} minutes`;
}

/** The three words `--repeat` takes, as a schedule at one time of day: `weekly` is the weekday of the date it is given with. */
function scheduleOfRepeat(repeat: ReminderRepeat, at: readonly number[], weekday: number | undefined): ReminderSchedule {
  return repeat === "daily" ? { at } : { at, days: repeat === "weekdays" ? [1, 2, 3, 4, 5] : [weekday ?? 1] };
}

/** The time of day a repeat takes when the person gave none: the start of a day, in minutes, and as it is said. */
const DEFAULT_AT = 9 * 60;
const DEFAULT_WORDS = "9 am";

const TIME_FORMS = "YYYY-MM-DDTHH:MM for one time, or HH:MM times of day with --days or --dates for a repeat.";

/** What every refusal of a yearly shape says: no schedule repeats by the year, so a birthday is set once, for its next date. */
const NO_YEARLY =
  "Nothing repeats by the year: set a birthday or another yearly date for its next date, once (--at YYYY-MM-DDTHH:MM, no --repeat), and say it is for that date only.";

/** The hint of a refused `--at` when a reminder is added: its forms, and how a date each year is set. */
const ADD_AT_HINT = `${TIME_FORMS} ${NO_YEARLY}`;

/** The same for a change of one that fires once, which keeps its own day or time of day. */
const CHANGE_FORMS = "HH:MM for another time that day, YYYY-MM-DD for another day at its time, or YYYY-MM-DDTHH:MM for both.";

/** What the answer asks the model to say besides the time: a default it filled in, an hour it read. */
function sayings(defaulted: true | undefined, bare: true | undefined): string {
  const filled = defaulted === true ? ` No time of day was given, so it is ${DEFAULT_WORDS}: say so.` : "";
  return bare === true ? `${filled} No am or pm was given, so the time is read inside waking hours: say it as written here.` : filled;
}

/** Waking hours, in whole hours: a reminder a person gives no am or pm for is set inside them (8 am to 10 pm), so a bare 7 is 7 pm. */
const WAKING_FROM = 8;
const WAKING_TO = 22;

/** The window an "every N hours" reminder keeps when the person named none: waking hours, the same on every device and in every account. */
const WINDOW_FROM = WAKING_FROM * 60;
const WINDOW_UNTIL = WAKING_TO * 60;
const WINDOW_FROM_WORDS = "8 am";
const WINDOW_UNTIL_WORDS = "10 pm";

const GAP = /^(\d{1,3})\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)?$/i;

/** A gap such as `2h`, `90m` or `2 hours` in minutes; a bare number is hours. */
function gapMinutes(text: string): number {
  const [, amount, unit] = text.trim().match(GAP) ?? [];
  const minutes = amount === undefined ? 0 : Number(amount) * (unit === undefined || unit.toLowerCase().startsWith("h") ? 60 : 1);
  if (minutes < 18 || minutes > 12 * 60) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--every is a gap of 18 minutes to 12 hours, such as 2h or 90m.",
      hint: `Such as --every 2h. ${NO_YEARLY}`,
    });
  }
  return minutes;
}

const clockOf = (minutes: number): string => `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;

/**
 * The times of day `--every` lays out, 8 am to 10 pm, and what the answer says of the window. The window is code's to settle, never the model's: "every 2
 * hours" ran from 8 am on the web and from midnight on an Android phone, as each model run chose (owner-asks-9). Hours the person named are `--at` times.
 */
function spacedTimes(flags: {
  readonly every?: string | undefined;
  readonly at: readonly string[];
  readonly repeat?: ReminderRepeat | undefined;
  readonly dates: readonly string[];
}): { readonly at: string[]; readonly said: string } | undefined {
  if (flags.every === undefined) {
    return undefined;
  }
  if (flags.at.length > 0 || flags.repeat !== undefined || flags.dates.length > 0) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--every lays out the times itself: it does not go with --at, --repeat or --dates.",
      hint: "Give --every 2h alone (and --days if only some days); for hours the person named, give those as --at times.",
    });
  }
  const gap = gapMinutes(flags.every);
  const at: string[] = [];
  for (let minutes = WINDOW_FROM; minutes <= WINDOW_UNTIL; minutes += gap) {
    at.push(clockOf(minutes));
  }
  if (at.length > MAX_TIMES) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `That is ${at.length} times a day; ${MAX_TIMES} at most.`,
      hint: "Give a longer gap.",
    });
  }
  return { at, said: ` It runs ${WINDOW_FROM_WORDS} to ${WINDOW_UNTIL_WORDS} (waking hours): say so.` };
}

/** The zone a reminder is placed on: the name Intl settles on, so "utc" is "UTC"; an offset such as +05:00 is a zone Intl takes and the wire does not. */
function zoneOf(name: string | undefined): { readonly zone: string; readonly reader: Intl.DateTimeFormat } {
  if (name === undefined) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The person's time zone isn't known yet, so the time can't be placed.",
      hint: "Give --zone, such as Europe/Lisbon; ask the person if you don't know it.",
    });
  }
  const reader = zoneReader(name);
  const zone = reader.resolvedOptions().timeZone;
  if (!REMINDER_ZONE.test(zone)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--zone takes a time zone's IANA name, not an offset.",
      hint: "Such as Europe/Lisbon, America/New_York or UTC.",
    });
  }
  return { zone, reader };
}

type EveryFlags = Parameters<typeof spacedTimes>[0];

/** When a reminder first fires and how it repeats, from `--at`, `--days`, `--dates`, `--repeat` or `--every`; `windowSaid` is what the answer adds of an `--every` window it chose. */
function whenFor(
  flags: EveryFlags & WhenFlags,
  zone: string,
  reader: Intl.DateTimeFormat,
  now: number,
): ReturnType<typeof whenOf> & { readonly windowSaid: string } {
  const spaced = spacedTimes(flags);
  const laid = spaced === undefined ? flags : { ...flags, at: spaced.at, days: flags.days.length > 0 ? flags.days : (["daily"] as const) };
  return { ...whenOf(laid, zone, reader, now), windowSaid: spaced?.said ?? "" };
}

/** A first time must be ahead, and within the horizon. */
function checkedFirst(first: number, now: number): void {
  if (first <= now) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That time has already passed.",
      hint: "Give a time after now on the clock of --zone; sylo time now says what it is.",
    });
  }
  if (first - now > REMINDER_HORIZON_MS) {
    throw new CommandError({ code: "invalid_flag_value", message: "A reminder is set at most a year ahead.", hint: "Pick an earlier time." });
  }
}

/** A reminder's words as they are kept: one line, checked. */
function reminderWords(given: string): string {
  const text = cleanReminderText(plainTitleDashes(given));
  if (text === undefined) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `--text is one line of up to ${MAX_REMINDER_TEXT} characters.`,
      hint: "Shorten it to what they will read.",
    });
  }
  return text;
}

/** What a reminder's flags come to once checked: its words, zone, first time and repeat. */
function prepared(flags: Parameters<typeof whenFor>[0] & { readonly text: string; readonly zone?: string | undefined }, call: Call<SyloContext>) {
  const text = reminderWords(flags.text);
  const { zone, reader } = zoneOf(flags.zone ?? call.ctx.clock.zone?.());
  const now = call.ctx.clock.now();
  const when = whenFor(flags, zone, reader, now);
  checkedFirst(when.first, now);
  return { text, zone, ...when };
}

/** A reminder the person's words did not ask for is refused: no offer is made from it, so the model says nothing of it. */
function notAsked(): CommandError {
  return new CommandError({
    code: "not_asked",
    message: "Not set: no reminder was asked for.",
    hint: "A new day, time or words for one already set is sylo remind change.",
  });
}

const WHEN_FLAGS = [
  {
    name: "at",
    type: "string",
    description: `When, on the clock of --zone: ${TIME_FORMS}`,
    maxLength: 16,
    maxItems: MAX_TIMES,
  },
  {
    ...DAYS_FLAG,
    description: "Days it repeats on: weekdays, the weekend, daily or mon to sun. Not with --dates.",
  },
  {
    ...DATES_FLAG,
    description: "Days of the month it repeats on: 1 to 31 or last, one flag each. Not with --days.",
  },
  {
    name: "zone",
    type: "string",
    description: "IANA time zone such as Europe/Lisbon; the person's own when absent.",
    maxLength: 64,
  },
  {
    name: "repeat",
    type: "string",
    description: "With one date and time: daily, weekdays, or weekly on that weekday. --days does the same with times of day.",
    values: reminderRepeats,
  },
  {
    name: "every",
    type: "string",
    description: `A gap such as 2h or 90m, laid out over ${WINDOW_FROM_WORDS} to ${WINDOW_UNTIL_WORDS}; leave --at out. Hours they named: give --at times instead.`,
    maxLength: 16,
  },
] as const;

const [AT_FLAG, REPEAT_DAYS_FLAG, REPEAT_DATES_FLAG, ZONE_FLAG, REPEAT_FLAG, EVERY_FLAG] = WHEN_FLAGS;

const CHANGE_FLAGS = [
  { name: "id", type: "string", description: "The reminder's id, from sylo remind list.", required: true, maxLength: 22 },
  { name: "text", type: "string", description: "Its new words, in a line.", maxLength: 400 },
  { ...AT_FLAG, description: `The new time: ${CHANGE_FORMS} For a repeat, its new HH:MM times of day.` },
  REPEAT_DAYS_FLAG,
  REPEAT_DATES_FLAG,
  { ...ZONE_FLAG, description: "IANA time zone such as Europe/Lisbon, with a time; the reminder's own when absent." },
  { ...REPEAT_FLAG, description: "daily, weekdays, or weekly on its weekday, at its time of day unless --at gives one." },
  EVERY_FLAG,
] as const;

/** An add's `--repeat`, read by `repeatOf` and not by the flag reader, so a value it has no repeat for (yearly) is refused with how to set it. Its manual is at its length. */
const ADD_REPEAT_FLAG = {
  name: "repeat",
  type: "string",
  description: "With one date and time: daily, weekdays, or weekly on that weekday. Never yearly: set a birthday once.",
  maxLength: 16,
} as const;

const ADD_FLAGS = [
  { name: "text", type: "string", description: "What to remind them of, in a line.", required: true, maxLength: 400 },
  AT_FLAG,
  REPEAT_DAYS_FLAG,
  REPEAT_DATES_FLAG,
  ZONE_FLAG,
  ADD_REPEAT_FLAG,
  EVERY_FLAG,
] as const;

/** An add's `--repeat` as a repeat a reminder keeps, or the refusal that says how a date each year is set. */
function repeatOf(raw: string | undefined): ReminderRepeat | undefined {
  const repeat = reminderRepeats.find((each) => each === raw?.trim().toLowerCase());
  if (raw !== undefined && repeat === undefined) {
    throw new CommandError({ code: "invalid_flag_value", message: "--repeat takes daily, weekdays or weekly.", hint: NO_YEARLY });
  }
  return repeat;
}

/** What an answer adds where the time goes against something the person has told their Sylo: the line whole, and what to do with it. */
function againstSaid(line: string | undefined): string {
  return line === undefined
    ? ""
    : ` It goes against something said earlier: ${JSON.stringify(line)}. It stays as asked: say that in a few words in the same reply, and that another time moves it.`;
}

export const remindAdd = defineCommand(
  {
    namespace: "remind",
    action: "add",
    summary: "Remind the person at a time, once or repeating: a notification and a message, nothing to sign.",
    description: `It runs nothing and sends nothing to anyone: say it is set at once. Work done once then (a check): sylo ledger hold --in or --at (waits for a device). Work that repeats: a routine (sylo schedule). Text: one line, up to ${MAX_REMINDER_TEXT} characters, in their words. At most ${MAX_REMINDERS}. One command is the whole pattern. "Every 2 hours" is --every 2h alone. An hour they said with no am or pm goes bare (--at 8, or --at 2026-10-24T8 for a day): read in waking hours, 8 am to 10 pm. Say the time the answer gives. A repeat with no time of day (the 5th of every month): leave --at out, it is ${DEFAULT_WORDS}; never ask for a time.`,
    gate: "write",
    flags: ADD_FLAGS,
    output: { maxChars: 1400 },
    examples: [
      { command: 'sylo remind add --text "Call mom" --at 2026-10-24T18:00', description: "Once, today at 6 pm." },
      { command: 'sylo remind add --text "Drink water" --at 08:00 --at 10:00 --at 12:00 --days daily', description: "Three times a day: one reminder." },
      {
        command: 'sylo remind add --text "Drink water" --every 2h',
        description: `Every 2 hours, ${WINDOW_FROM_WORDS} to ${WINDOW_UNTIL_WORDS}.`,
      },
      { command: 'sylo remind add --text "Pay rent" --at 09:00 --dates 1', description: "The 1st of every month at 9." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const { text, zone, first, schedule, defaulted, bare, windowSaid } = prepared({ ...flags, repeat: repeatOf(flags.repeat) }, call);
    // Code already set this turn's reminder from the person's own words: one writer per ask.
    if (call.ctx.codeWrote?.("remind") === true) {
      throw new CommandError({ code: "not_asked", message: "It is already set." });
    }
    const added = await book(call).add({ text, at: first, zone, ...(schedule === undefined ? {} : { schedule }) });
    if (added.ok) {
      const repeat = schedule === undefined ? "" : `, ${repeatWords(schedule)}`;
      const set = `${whenText(added.at, zone)}${repeat}: ${JSON.stringify(text)}`;
      const said = `${sayings(defaulted, bare)}${windowSaid}`;
      return added.already === true
        ? `Already set, so nothing was added: ${set}. id ${added.id}.`
        : `Reminder set for ${set}. A notification and a message with these words come then; nothing needs a tap. It reads and writes nothing; work done once then (a summary, a check) is sylo ledger hold --in or --at, which waits while every device is away, and work that repeats is a routine: sylo schedule. Name the day as written here.${said}${againstSaid(added.against)} id ${added.id}.`;
    }
    switch (added.reason) {
      case "full":
        throw new CommandError({
          code: "limit_reached",
          message: `There are already ${MAX_REMINDERS} reminders, so nothing was set.`,
          hint: "Tell them to cancel one first, or list them with sylo remind list.",
        });
      case "limit":
        throw new CommandError({
          code: "limit_reached",
          message: "That's as many reminders as one reply sets.",
          hint: "Tell them what is left to set, and set it if they ask again.",
        });
      case "not_allowed":
        throw new CommandError({
          code: "not_allowed",
          message: "Not set: a reminder is set only in a turn that answers the person's own message.",
          hint: "Tell them it wasn't set.",
        });
      // Their words asked for no reminder (a plan, a goal, a problem they told): none is set for them, and none is offered.
      case "not_asked":
        throw notAsked();
      case "unchecked":
        throw new CommandError({
          code: "unavailable",
          message: "Not set: it couldn't be checked just now.",
          hint: "Tell them it wasn't set (it couldn't be checked just now) and to ask again shortly.",
        });
      case "unavailable":
        throw new CommandError({
          code: "unavailable",
          message: "Reminders can't be set just now, so nothing was set.",
          hint: "Tell them it wasn't set, and try again later.",
        });
    }
  },
);

interface WhenFlags {
  readonly at: readonly string[];
  readonly days: Parameters<typeof weekdaysOf>[0];
  readonly dates: readonly string[];
  readonly repeat?: ReminderRepeat | undefined;
}

/** Refuses flags that say two things, and returns the `--at` values that are dates with their times. */
function checkedWhen(flags: WhenFlags): NonNullable<ReturnType<typeof wallOf>>[] {
  const dated = flags.at.map((each) => wallOf(each)).filter((wall) => wall !== undefined);
  if (flags.repeat !== undefined && (flags.days.length > 0 || flags.dates.length > 0)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--repeat and --days or --dates say the same thing twice.",
      hint: "Give --days or --dates with times of day.",
    });
  }
  if (flags.days.length > 0 && flags.dates.length > 0) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--days and --dates say two things: weekdays, or days of the month.",
      hint: "Give --days for a weekly one, --dates for a monthly one.",
    });
  }
  if (dated.length > 0 && dated.length !== flags.at.length) {
    throw new CommandError({ code: "invalid_flag_value", message: "--at is a date and time or times of day, not both.", hint: TIME_FORMS });
  }
  if (dated.length > 1) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "Only one --at can be a date and time.",
      hint: "For several times a day, give times of day (HH:MM) with --days daily.",
    });
  }
  return dated;
}

// an hour as people say it: no leading zero (07 is 24-hour notation, taken as written and refused as it always was)
const BARE_HOUR = /^(?:0|[1-9]\d?)$/;
const DAY_AND_BARE_HOUR = /^(\d{4}-\d{2}-\d{2})T(0|[1-9]\d?)$/;

/**
 * The hours of the day a bare hour may mean, in the order they are tried: an hour with no am or pm is read inside waking hours (8 am to 10 pm), so 7 is
 * 7 pm only, 8 to 10 are 8 to 10 am and then pm, 11 is 11 am, 12 is noon, and 13 to 23 are what they say. Code settles this, never the model: a model asked
 * for "tomorrow at 8" chose 8 pm once in three (owner-asks-8), and the same words must give the same time every time.
 */
export function bareHours(hour: number): number[] {
  if (hour === 0 || (hour > 12 && hour <= 23)) {
    return [hour];
  }
  const readings = hour === 12 ? [12] : [hour, hour + 12];
  return readings.filter((each) => each >= WAKING_FROM && each <= WAKING_TO);
}

const two = (value: number): string => String(value).padStart(2, "0");
const dayString = (day: Pick<WallTime, "year" | "month" | "day">, hour: number): string => `${day.year}-${two(day.month)}-${two(day.day)}T${two(hour)}:00`;

/** The hour of an `--at` value that is one with no am or pm, and the day it names (YYYY-MM-DD) when it names one. */
function bareOf(each: string): { readonly hour: number; readonly day?: string } | undefined {
  const named = each.match(DAY_AND_BARE_HOUR);
  if (named !== null) {
    return { hour: Number(named[2]), day: named[1] ?? "" };
  }
  return BARE_HOUR.test(each) ? { hour: Number(each) } : undefined;
}

/** The first of `hours` on `day` that is still ahead, as a whole time. */
function aheadOn(day: Pick<WallTime, "year" | "month" | "day">, hours: readonly number[], zone: Intl.DateTimeFormat, now: number): string | undefined {
  const ahead = hours.find((each) => instantOf({ ...day, hour: each, minute: 0 }, zone) > now);
  return ahead === undefined ? undefined : dayString(day, ahead);
}

/**
 * One `--at` value that is an hour with no am or pm, made a whole time, or undefined for any other. On a day named, or with no day, the earliest reading
 * inside waking hours that is still ahead (so tomorrow's 8 is 8 am, and today's 8 asked at 2 pm is 8 pm; no day is the next one from now). A day named whose
 * every reading has passed gets the earliest, for the check that follows to say it has. A repeat, or several times given, has no day to be ahead of: the
 * earliest reading as a time of day, which is what the checks that follow read.
 */
function bareReading(each: string, byTimeOfDay: boolean, zone: Intl.DateTimeFormat, now: number): string | undefined {
  const bare = bareOf(each);
  if (bare === undefined) {
    return undefined;
  }
  const hours = bareHours(bare.hour);
  const written = bare.day === undefined ? undefined : dayOf(bare.day);
  if (hours.length === 0 || (bare.day !== undefined && written === undefined)) {
    return undefined;
  }
  if (bare.day === undefined && byTimeOfDay) {
    return `${two(hours[0] ?? 0)}:00`;
  }
  return firstAhead(written, hours, zone, now);
}

/** The first reading ahead on the day named, or today and tomorrow when none is; the earliest on the day named when none is ahead. */
function firstAhead(written: WallTime | undefined, hours: readonly number[], zone: Intl.DateTimeFormat, now: number): string {
  const today = wallTime(now, zone);
  for (const day of written === undefined ? [today, addDays(today, 1)] : [written]) {
    const found = aheadOn(day, hours, zone, now);
    if (found !== undefined) {
      return found;
    }
  }
  return dayString(written ?? today, hours[0] ?? 0);
}

/**
 * The `--at` values with each bare hour made a whole time (`bareReading`): `8` and `2026-11-03T8` are the hour as the person said it, no am or pm. Anything
 * else is left as it was written, and the checks that follow refuse what is wrong with it. `chose` says one was made, for the answer.
 */
function withBareHours(flags: WhenFlags, zone: Intl.DateTimeFormat, now: number): { readonly at: string[]; readonly chose: boolean } {
  const repeating = flags.repeat !== undefined || flags.days.length > 0 || flags.dates.length > 0;
  const read = flags.at.map((each) => bareReading(each, repeating || flags.at.length > 1, zone, now));
  return { at: flags.at.map((each, index) => read[index] ?? each), chose: read.some((each) => each !== undefined) };
}

/**
 * What the flags say about when: the first instant and the repeat's schedule, none for a reminder that fires once. One date and time is a time (once, or
 * the first of a repeat that `--repeat`, `--days` or `--dates` names); times of day repeat on the days or dates named, or are the next such time once.
 */
function whenOf(
  given: WhenFlags,
  zone: string,
  reader: Intl.DateTimeFormat,
  now: number,
): { readonly first: number; readonly schedule?: ReminderSchedule; readonly defaulted?: true; readonly bare?: true } {
  const { at, chose } = withBareHours(given, reader, now);
  const flags = { ...given, at };
  const settled = whenOfFlags(flags, zone, reader, now);
  return chose ? { ...settled, bare: true } : settled;
}

function whenOfFlags(
  flags: WhenFlags,
  zone: string,
  reader: Intl.DateTimeFormat,
  now: number,
): { readonly first: number; readonly schedule?: ReminderSchedule; readonly defaulted?: true } {
  const dated = checkedWhen(flags);
  const repeating = flags.repeat !== undefined || flags.days.length > 0 || flags.dates.length > 0;
  if (flags.at.length === 0) {
    return atDefault(flags, repeating, zone, now);
  }
  const wall = dated[0];
  if (wall !== undefined) {
    const at = instantOf(wall, reader);
    if (!repeating) {
      return { first: at };
    }
    const minutes = wall.hour * 60 + wall.minute;
    const schedule =
      flags.repeat !== undefined
        ? scheduleOfRepeat(flags.repeat, [minutes], new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay() || 7)
        : scheduleOfDays(flags, [minutes]);
    return placed(schedule, zone, at);
  }
  const times = [...new Set(flags.at.map((each) => timeOfDay(each)))].sort((a, b) => a - b);
  if (!repeating) {
    if (times.length > 1) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "Several times a day are one repeating reminder.",
        hint: "Add --days daily (or the days they said), or give one date and time for a single one.",
      });
    }
    return placed({ at: times }, zone, now + 1, true);
  }
  if (flags.repeat === "weekly") {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--repeat weekly goes with a date and time.",
      hint: "With times of day, name the weekday: --days mon.",
    });
  }
  return placed(flags.repeat !== undefined ? scheduleOfRepeat(flags.repeat, times, undefined) : scheduleOfDays(flags, times), zone, now + 1);
}

/** A repeat with no time of day is set for the start of the day, and said so: the person is never asked what a sensible default settles. */
function atDefault(
  flags: WhenFlags,
  repeating: boolean,
  zone: string,
  now: number,
): { readonly first: number; readonly schedule?: ReminderSchedule; readonly defaulted: true } {
  if (!repeating || flags.repeat === "weekly") {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--at is missing: when does it fire?",
      hint: `Give --at (${TIME_FORMS}) Leave it out only for a repeat (--days, --dates or --repeat daily or weekdays): it is then ${DEFAULT_WORDS}.`,
    });
  }
  const schedule = flags.repeat !== undefined ? scheduleOfRepeat(flags.repeat, [DEFAULT_AT], undefined) : scheduleOfDays(flags, [DEFAULT_AT]);
  return { ...placed(schedule, zone, now + 1), defaulted: true };
}

/** The schedule `--days` or `--dates` names at `at` (times of day in minutes). */
function scheduleOfDays(flags: WhenFlags, at: readonly number[]): ReminderSchedule {
  if (flags.dates.length > 0) {
    return { at, dates: datesOf(flags.dates) };
  }
  const days = weekdaysOf(flags.days);
  return flags.days.includes("daily") || days.length === 0 || days.length === 7 ? { at } : { at, days };
}

/** The first instant at or after `from` that the schedule names; `once` keeps a single next time and no repeat. */
function placed(schedule: ReminderSchedule, zone: string, from: number, once = false): { readonly first: number; readonly schedule?: ReminderSchedule } {
  if (!checkSchedule({ tz: zone, ...schedule }).ok) {
    throw new CommandError({ code: "invalid_flag_value", message: "That isn't a schedule a reminder can keep.", hint: TIME_FORMS });
  }
  const first = occurrences({ tz: zone, ...schedule }, from, 1)[0];
  if (first === undefined) {
    throw new CommandError({ code: "invalid_flag_value", message: "That schedule has no next time.", hint: TIME_FORMS });
  }
  return once ? { first } : { first, schedule };
}

function timeOfDay(text: string, forms: string = ADD_AT_HINT): number {
  try {
    return minutesOf(text);
  } catch (error) {
    throw new CommandError({ code: "invalid_flag_value", message: "--at takes a date and time or a time of day.", hint: forms }, { cause: error });
  }
}

export const remindList = defineCommand(
  {
    namespace: "remind",
    action: "list",
    summary: `List the person's reminders: when each fires and what it says, soonest first, then those fired in the last ${FIRED_HOURS} hours.`,
    gate: "read",
    output: { maxChars: 4000 },
    examples: [{ command: "sylo remind list", description: "Every reminder they have set." }],
  },
  async (_flags, call: Call<SyloContext>) => {
    const held = book(call);
    const read = await held.list();
    if (read === "unavailable") {
      throw new CommandError({
        code: "unavailable",
        message: "Reminders can't be read just now.",
        hint: "Tell them you couldn't look, and try again later.",
      });
    }
    // A one-time reminder leaves the active list when it fires; listed here, it reads as fired and not as never set.
    const fired = (await held.fired?.()) ?? [];
    const done = fired === "unavailable" ? [] : fired;
    if (done.length === 0) {
      return read.length === 0 ? "No reminders set." : read.map(describe).join("\n");
    }
    const coming = read.length === 0 ? "None still to come." : read.map(describe).join("\n");
    return `${coming}\nFired in the last ${FIRED_HOURS} hours, once each and done:\n${done.map(describeFired).join("\n")}`;
  },
);

/**
 * Only Sylo's own code takes a reminder off, from the person's words, so this writer's refusal is not about whose turn it is. It says what was and was not done in words
 * a reply can carry as they are: no "command", no "turn", nothing of how the removal is done.
 */
const CODE_CANCELS = {
  message: "Nothing was cancelled: a reminder comes off when the person's own message names which one.",
  hint: "To move or reword it, sylo remind change instead. Else tell them in one short line that nothing was cancelled, and to say which reminder (its day or time). Say nothing of how it is done.",
} as const;

export const remindCancel = defineCommand(
  {
    namespace: "remind",
    action: "cancel",
    summary: "Cancel a reminder, at the person's word.",
    description: "It never fires again. They can cancel it in their Tasks too.",
    gate: "write",
    flags: [{ name: "id", type: "string", description: "The reminder's id, from sylo remind list.", required: true, maxLength: 22 }],
    output: { maxChars: 200 },
    examples: [{ command: "sylo remind cancel --id m-abcdefg234", description: "They no longer need that reminder." }],
  },
  async (flags, call: Call<SyloContext>) => {
    if (!REMINDER_ID.test(flags.id)) {
      throw new CommandError({ code: "invalid_flag_value", message: "--id is a reminder's id, such as m-abcdefg234.", hint: "sylo remind list lists them." });
    }
    const ended = await book(call).cancel(flags.id);
    switch (ended) {
      case "cancelled":
        return "Reminder cancelled; it won't fire.";
      case "unknown":
        throw new CommandError({ code: "not_found", message: "No reminder has that id.", hint: "sylo remind list lists them." });
      case "not_allowed":
        throw new CommandError({
          code: "not_allowed",
          ...CODE_CANCELS,
        });
      case "not_asked":
        throw new CommandError({
          code: "not_allowed",
          message: "Not cancelled: that is not what was asked for. Cancel only what was asked.",
          hint: "Tell them it wasn't cancelled. They can cancel it in their Tasks.",
        });
      case "unchecked":
        throw new CommandError({
          code: "unavailable",
          message: "Not cancelled: it couldn't be checked just now.",
          hint: "Tell them it wasn't cancelled (it couldn't be checked just now). They can cancel it in their Tasks.",
        });
      case "unavailable":
        throw new CommandError({
          code: "unavailable",
          message: "Reminders can't be changed just now, so nothing was cancelled.",
          hint: "Tell them it wasn't cancelled.",
        });
    }
  },
);

const DAY_ALONE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_AND_SHORT_CLOCK = /^(\d{4}-\d{2}-\d{2}T)(\d:\d{2})$/;
const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const daySaid = (wall: Pick<WallTime, "year" | "month" | "day">): string => `${wall.year}-${two(wall.month)}-${two(wall.day)}`;
const weekdayOf = (wall: Pick<WallTime, "year" | "month" | "day">): number => new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay() || 7;
const daysOf = (days: readonly number[] | undefined): (typeof DAY_NAMES)[number][] => (days ?? []).flatMap((day) => DAY_NAMES[day - 1] ?? []);

/** Whether an `--at` value names a day. */
const namesDay = (each: string): boolean => DAY_ALONE.test(each) || DAY_AND_BARE_HOUR.test(each) || wallOf(each) !== undefined;

/** The schedule a reminder keeps, from the line that lists it; none for one that fires once. */
function keptSchedule(was: ReminderLine, wall: WallTime): ReminderSchedule | undefined {
  return was.schedule ?? (was.repeat === undefined ? undefined : scheduleOfRepeat(was.repeat, [wall.hour * 60 + wall.minute], weekdayOf(wall)));
}

/** An `--at` value that names a day, made whole: a day alone takes the reminder's time of day. Any other is left as it is. */
function wholeDay(each: string, wall: WallTime): string {
  return DAY_ALONE.test(each) ? `${each}T${two(wall.hour)}:${two(wall.minute)}` : each.replace(DAY_AND_SHORT_CLOCK, "$10$2");
}

/** One `--at` value for a reminder that fires once, made whole from the reminder as it is: a time of day alone keeps its day, a day alone its time of day. */
function wholeFrom(each: string, wall: WallTime): string {
  const day = wholeDay(each, wall);
  if (namesDay(day)) {
    return day;
  }
  return `${daySaid(wall)}T${BARE_HOUR.test(each) ? each : clockOf(timeOfDay(each, CHANGE_FORMS))}`;
}

/** The instant a changed repeat starts from: now, or where its first time is still further ahead than its schedule's own next, that time (its day, when its times of day change). */
function startOf(was: ReminderLine, kept: ReminderSchedule | undefined, wall: WallTime, reader: Intl.DateTimeFormat, now: number, timesKept: boolean): number {
  const next = kept === undefined ? undefined : occurrences({ tz: was.zone, ...kept }, now + 1, 1)[0];
  if (next !== undefined && was.at <= next) {
    return now + 1;
  }
  return Math.max(now + 1, timesKept ? instantOf(wall, reader) : dayStart(wall, reader));
}

const dayStart = ({ year, month, day }: Pick<WallTime, "year" | "month" | "day">, reader: Intl.DateTimeFormat): number =>
  instantOf({ year, month, day, hour: 0, minute: 0 }, reader);

/** The instant a repeat whose `--at` is a day alone starts from: that day, or now when it is today; a day that is past is left so, and refused as passed. */
function startOn(day: WallTime, reader: Intl.DateTimeFormat, now: number): number {
  return dayStart(addDays(day, 1), reader) > now ? Math.max(now + 1, dayStart(day, reader)) : dayStart(day, reader);
}

/** The days a change's flags give a repeat, with what `--repeat` says as days: its weekday is the reminder's own. */
function changedDays(flags: WhenFlags, wall: WallTime): WhenFlags {
  if (flags.repeat === undefined || flags.days.length > 0 || flags.dates.length > 0) {
    return flags;
  }
  return { ...flags, repeat: undefined, days: flags.repeat === "weekly" ? daysOf([weekdayOf(wall)]) : [flags.repeat] };
}

/** When a changed reminder fires: what its flags say, and what they leave out as the reminder has it (a repeat's days, times and start, a single one's day or its time). */
function changedWhen(flags: EveryFlags & WhenFlags, was: ReminderLine, zone: string, reader: Intl.DateTimeFormat, now: number): ReturnType<typeof whenFor> {
  // What it keeps it keeps as it reads on its own clock.
  const wall = wallTime(was.at, zoneReader(was.zone));
  const kept = keptSchedule(was, wall);
  const repeats = flags.repeat !== undefined || flags.days.length > 0 || flags.dates.length > 0 || flags.every !== undefined;
  if (!repeats && kept === undefined) {
    return whenFor({ ...flags, at: flags.at.map((each) => wholeFrom(each, wall)) }, zone, reader, now);
  }
  const [only] = flags.at;
  const day = repeats && flags.every === undefined && flags.at.length === 1 && only !== undefined && DAY_ALONE.test(only) ? dayOf(only) : undefined;
  if (day !== undefined) {
    const from = changedFlags({ ...flags, at: [] }, kept, { ...wall, year: day.year, month: day.month, day: day.day }, repeats);
    const onDay = whenFor(from, zone, reader, now);
    return onDay.schedule === undefined ? onDay : { ...onDay, ...placed(onDay.schedule, zone, startOn(day, reader, now)) };
  }
  const own = changedFlags(flags, kept, wall, repeats);
  // A date given is where it starts.
  if (own.at.some(namesDay)) {
    return whenFor(own, zone, reader, now);
  }
  const read = repeats ? whenFor(own, zone, reader, now) : whenFor({ ...own, days: ["daily"] }, zone, reader, now);
  const schedule = repeats ? read.schedule : { ...kept, at: read.schedule?.at ?? [] };
  return schedule === undefined
    ? read
    : { ...read, ...placed(schedule, zone, startOf(was, kept, wall, reader, now, flags.at.length === 0 && flags.every === undefined)) };
}

/** A repeat's flags with what they leave out as the reminder has it: its times, and for `--every` its days; refused where that cannot be kept. */
function changedFlags(flags: EveryFlags & WhenFlags, kept: ReminderSchedule | undefined, wall: WallTime, repeats: boolean): EveryFlags & WhenFlags {
  const at = flags.at.map((each) => wholeDay(each, wall));
  if (!repeats && at.some(namesDay)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That reminder repeats, so a date would leave it firing once.",
      hint: "Give times of day (--at 09:15) to move every one of them, or --days or --dates for other days. One of its times can't be moved alone.",
    });
  }
  if (flags.every !== undefined) {
    return everyFlags({ ...flags, at }, kept);
  }
  const times = (kept?.at ?? [wall.hour * 60 + wall.minute]).map(clockOf);
  const whole = { ...flags, at: at.length > 0 ? at : times };
  return at.some(namesDay) ? whole : { ...whole, ...changedDays(whole, wall) };
}

/** `--every` on a reminder that repeats keeps its weekdays; its days of the month it cannot. */
function everyFlags(flags: EveryFlags & WhenFlags, kept: ReminderSchedule | undefined): EveryFlags & WhenFlags {
  if (flags.days.length > 0) {
    return flags;
  }
  if (kept?.dates !== undefined) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That reminder is on days of the month, which --every does not go with.",
      hint: "Give --days with it (--days daily), or --at times of day to keep its days of the month.",
    });
  }
  return { ...flags, days: daysOf(kept?.days) };
}

/** What a change's flags come to: the reminder as it will be, and what the answer adds. */
function changedTo(
  flags: EveryFlags & WhenFlags & { readonly text?: string | undefined; readonly zone?: string | undefined },
  was: ReminderLine,
  call: Call<SyloContext>,
): { readonly draft: ReminderEdit; readonly said: string } {
  const timed = flags.at.length > 0 || flags.days.length > 0 || flags.dates.length > 0 || flags.repeat !== undefined || flags.every !== undefined;
  if (!timed && (flags.text === undefined || flags.zone !== undefined)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "Say what changes: --text, or when it fires (--at, --days, --dates, --repeat or --every). --zone goes with a time.",
      hint: "Such as sylo remind change --id m-abcdefg234 --at 09:15.",
    });
  }
  const text = flags.text === undefined ? was.text : reminderWords(flags.text);
  if (!timed) {
    const { at, zone, schedule, repeat } = was;
    return {
      draft: { text, at, zone, ...(schedule !== undefined ? { schedule } : {}), ...(schedule === undefined && repeat !== undefined ? { repeat } : {}) },
      said: "",
    };
  }
  const { zone, reader } = zoneOf(flags.zone ?? was.zone);
  const now = call.ctx.clock.now();
  const { first, schedule, defaulted, bare, windowSaid } = changedWhen(flags, was, zone, reader, now);
  checkedFirst(first, now);
  // New words are the person's own, so the contact's card they replace is let go; a new time alone keeps it.
  const card = flags.text === undefined && was.request !== undefined ? { request: was.request } : {};
  return { draft: { text, at: first, zone, ...(schedule === undefined ? {} : { schedule }), ...card }, said: `${sayings(defaulted, bare)}${windowSaid}` };
}

export const remindChange = defineCommand(
  {
    namespace: "remind",
    action: "change",
    summary: "Move or reword a reminder they have, at the person's word.",
    description:
      "It stays the one reminder, under its id: give only what changes. --at 09:15 keeps its day, --at 2026-10-24 its time of day; a repeating one keeps the days or the times you leave out. Never cancel it and set another instead. Say the time the answer gives.",
    gate: "write",
    flags: CHANGE_FLAGS,
    output: { maxChars: 1400 },
    examples: [
      { command: "sylo remind change --id m-abcdefg234 --at 09:15", description: "The same day, at 9:15." },
      { command: "sylo remind change --id m-abcdefg234 --at 2026-10-24T18:00", description: "Another day and time." },
      { command: 'sylo remind change --id m-abcdefg234 --text "Ask about the refund"', description: "New words, the same time." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    if (!REMINDER_ID.test(flags.id)) {
      throw new CommandError({ code: "invalid_flag_value", message: "--id is a reminder's id, such as m-abcdefg234.", hint: "sylo remind list lists them." });
    }
    const held = book(call);
    if (held.change === undefined) {
      throw new CommandError({
        code: "unavailable",
        message: "Not changed: a reminder can't be changed here.",
        hint: "Tell them it wasn't changed. Cancelling it and setting another, if they ask for that, does the same.",
      });
    }
    const lines = await held.list();
    if (lines === "unavailable") {
      throw changeRefused("unavailable");
    }
    const was = lines.find((each) => each.id === flags.id);
    if (was === undefined) {
      throw changeRefused("unknown");
    }
    const { draft, said } = changedTo(flags, was, call);
    const ended = await held.change(flags.id, draft);
    if (!ended.ok) {
      throw changeRefused(ended.reason);
    }
    const repeats: ReminderLine = { id: flags.id, ...draft, at: ended.at };
    const now = `${firing(repeats)}: ${JSON.stringify(draft.text)}`;
    return ended.already === true
      ? `Already so, so nothing changed: ${now}. id ${flags.id}.`
      : `Reminder changed. It is now ${now}. Name the day as written here.${said}${againstSaid(ended.against)} id ${flags.id}.`;
  },
);

/** Why a reminder was not changed, in words a reply can carry. */
function changeRefused(reason: Exclude<ReminderChanged, { readonly ok: true }>["reason"]): CommandError {
  switch (reason) {
    case "unknown":
      return new CommandError({ code: "not_found", message: "No reminder has that id.", hint: "sylo remind list lists them." });
    case "present":
      return new CommandError({
        code: "invalid_flag_value",
        message: "Not changed: another reminder already says the same then.",
        hint: "Tell them both are there as they were.",
      });
    case "not_allowed":
      return new CommandError({
        code: "not_allowed",
        message: "Not changed: a reminder is changed only for the person's own message.",
        hint: "Tell them it wasn't changed.",
      });
    case "not_asked":
      return new CommandError({
        code: "not_asked",
        message: "Not changed: no change to it was asked for.",
        hint: "Leave it as it is. Change one only when the message asks for it.",
      });
    case "unchecked":
      return new CommandError({
        code: "unavailable",
        message: "Not changed: it couldn't be checked just now.",
        hint: "Tell them it wasn't changed (it couldn't be checked just now) and to ask again shortly.",
      });
    case "unavailable":
      return new CommandError({
        code: "unavailable",
        message: "Reminders can't be changed just now, so nothing was changed.",
        hint: "Tell them it wasn't changed, and try again later.",
      });
  }
}

/** When a reminder fires and how it repeats, as `sylo remind list` says it: `Thursday 24 October 2026 at 6 pm (Europe/Lisbon), every day`. */
export function firing(each: ReminderLine): string {
  let repeat = "";
  if (each.schedule !== undefined) {
    repeat = `, ${repeatWords(each.schedule)}`;
  } else if (each.repeat !== undefined) {
    repeat = `, ${REPEAT_WORDS[each.repeat]}`;
  }
  return `${whenText(each.at, each.zone)}${repeat}`;
}

/** What a row made from a contact's card says after its fixed words (commands spec, rules 193 and 195). */
export const FROM_CARD = "from a contact's card";

/** `<id>: <when>[, every day]: "<text>"`; the words as JSON, so a line break or a quote in them cannot pass for a line of the list. */
export function describe(each: ReminderLine): string {
  return `${each.id}: ${firing(each)}: ${quotedText(each)}`;
}

/** `<id>: fired <when>: "<text>"`, a one-time reminder that has fired, its words as JSON as `describe` gives them. */
function describeFired(each: FiredReminderLine): string {
  return `${each.id}: fired ${whenText(each.at, each.zone)}: ${quotedText(each)}`;
}

/** A reminder's words as JSON, and where they are from when it was made from a contact's card. */
function quotedText(each: { readonly text: string; readonly request?: string }): string {
  return each.request === undefined ? JSON.stringify(each.text) : `${JSON.stringify(each.text)}, ${FROM_CARD}`;
}

export const REMIND: Namespace<SyloContext> = defineNamespace({ name: "remind", summary: "At a time, when asked." }, [
  remindAdd,
  remindList,
  remindChange,
  remindCancel,
]);
