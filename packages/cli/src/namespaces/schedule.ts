// `sylo schedule`: routines, the work your Sylo does at set times while every device sleeps (docs/specs/commands/v1.md, rules 47 to 49).
// Making or changing one only proposes it: a routine card asks the person's device to sign it, and nothing outside what your Sylo keeps
// changes until one does. Stopping and pausing change only your Sylo's own record, so they answer at once. Running one now starts a run
// outside its times, only where the person is (rule 77), and says it started: never that it's done.

import {
  type AllowanceKind,
  allowanceKey,
  MAX_ALLOWANCE_FIELDS,
  MAX_ALLOWANCE_TO,
  MAX_ALLOWANCES,
  MAX_PER_DAY,
  MAX_PER_RUN,
  type RoutineAllowance,
} from "@sylo/protocol/client/routine-allow";
import { checkSchedule } from "@sylo/protocol/keyrelease/schedule";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import {
  type ConnectionWanted,
  NOT_STARTED_WITHOUT_ASK,
  type RoutineChange,
  type RoutineSchedule,
  type RoutineScope,
  type RoutineView,
  routineScopes,
  SCHEDULE_DAYS,
  type SyloContext,
} from "../context.ts";
import { endedWords, nextRunWords, routineAlikeText, routineDeclinedText, routineJoinedText, routineLiveText, routineText } from "../output.ts";
import { titleFlag } from "../title.ts";
import { actTool } from "./app.ts";
import { readGivenArgs } from "./app-tool.ts";
import { TEST_CONNECTION } from "./test-send.ts";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const DAY_WORDS = SCHEDULE_DAYS;
const READS = ["core", "conversation", "connectors", "files", "profile"] as const;
/** The weekdays a word for several names, Monday 1 to Sunday 7. */
export const SPANS: Readonly<Record<string, readonly number[]>> = Object.freeze({ weekdays: [1, 2, 3, 4, 5], weekend: [6, 7] });
const STATE_WORDS: Readonly<Record<RoutineView["state"], string>> = Object.freeze({ active: "on", paused: "paused", stopping: "stopping" });
/** The most times of day a schedule names (the key release spec, rule 8). */
export const MAX_TIMES = 48;
/** A time of day: `07:45`, `7:45`, or on the 12-hour clock `5:56 AM`, `5:56pm`, `5 pm` (the person says it that way, and so does a model quoting them). */
const TIME = /^(\d{1,2})(?::([0-5]\d))?\s*([ap]\.?m\.?)?$/i;

const ID_FLAG = { name: "id", type: "string", description: "The routine's id, from sylo schedule list.", required: true, maxLength: 22 } as const;
export const AT_FLAG = { name: "at", type: "string", description: "A time it runs, HH:MM or 5:56 AM.", maxLength: 10, maxItems: MAX_TIMES } as const;
export const DAYS_FLAG = {
  name: "days",
  type: "string",
  description: "Which days: weekdays, weekend, daily or such as mon. Daily without it.",
  values: DAY_WORDS,
  maxItems: 7,
} as const;
/** The days of the month a schedule names (the key release spec, rule 8): numbers 1 to 31 and `last`, one flag each. */
export const DATES_FLAG = {
  name: "dates",
  type: "string",
  description: "Days of the month, for a monthly one: 1 to 31 or last. Not with --days.",
  maxLength: 4,
  maxItems: 32,
} as const;
const LAST_WORD = "last";
const TZ_FLAG = {
  name: "tz",
  type: "string",
  description: "An IANA time zone; theirs from your settings line when absent.",
  maxLength: 64,
} as const;
const READS_FLAG = {
  name: "reads",
  type: "string",
  description: "Only what it must read beyond your notes. None for a price watch.",
  values: READS,
  maxItems: 5,
} as const;
const TITLE_FLAG = {
  name: "title",
  type: "string",
  description: "What it does, in their language; it heads the card they sign: name the thing.",
  maxLength: 80,
} as const;
const ALLOW_FLAG = {
  name: "allow",
  type: "string",
  description: "An action it may take without asking, signed with it: a command, then its options.",
  maxLength: 400,
  maxItems: MAX_ALLOWANCES,
} as const;
/**
 * The commands a routine may be allowed to run without asking (rule 154): a connected account carries each out, but the test send, which
 * reaches no one and names no account, in the builds that offer it.
 */
const ALLOWABLE: ReadonlyMap<string, { readonly namespace: string; readonly kind?: AllowanceKind; readonly connection?: string }> = new Map([
  ["mail send", { namespace: "mail", kind: "send" }],
  ["calendar add", { namespace: "calendar", kind: "event" }],
  ["calendar change", { namespace: "calendar", kind: "event" }],
  ["app act", { namespace: "app" }],
  ["test send", { namespace: "test", kind: "send", connection: TEST_CONNECTION }],
]);
const SAME_AS_FLAG = {
  name: "same-as",
  type: "string",
  description: "The waiting card or routine this is the same as: no second card.",
  maxLength: 64,
} as const;
const NEW_FLAG = {
  name: "new",
  type: "boolean",
  description: "Only when told a routine exists at these times and yours is another.",
} as const;
const ASKED_FLAG = {
  name: "asked",
  type: "boolean",
  description: "Only when their own words this turn ask for this very change, even if they turned it down before.",
} as const;
const INSTRUCTIONS_FLAG = {
  name: "instructions",
  type: "string",
  description: "Each run's task, written to yourself: it can't see this conversation.",
  maxLength: 2000,
} as const;

/** What a result says of where the card is: the screen they are using, never which device (a model told "on your device" says it to a person who is on the web). */
const ON_THEIR_SCREEN = "on the screen they are using";
const NEVER_WHERE = "never say where it is";

/**
 * The line a waiting routine card gives the call, which marks the card it opened for the loop (`Call.cards`): the loop never reads it from these words. It
 * states where the card is as the screen the person is using, and tells the work not to name a place.
 */
function pendingText(call: Call<SyloContext>, schedule: string): string {
  const said = routineText("pending", schedule);
  call.cards?.push("routine");
  return said.replace("is on the person's device, waiting for their signature.", `is ${ON_THEIR_SCREEN}, waiting for their signature (${NEVER_WHERE}).`);
}

/**
 * The line for a routine already waiting on an open card; words as `pendingText`. The work that joined is told the card's outcome as the work that opened
 * it is (rule 47), so it waits for their tap too, and the card is marked for the loop as `pendingText` marks it.
 */
function joinedText(call: Call<SyloContext>, title: string | undefined): string {
  const said = routineJoinedText(title);
  call.cards?.push("routine");
  return said
    .replace("is already on the person's device", `is already ${ON_THEIR_SCREEN}`)
    .replace(", so no second card was made.", ` (${NEVER_WHERE}), so no second card was made.`);
}

export const scheduleCreate = defineCommand(
  {
    namespace: "schedule",
    action: "create",
    summary: "Propose a routine: work done at set times, even while they sleep; they sign it.",
    description:
      "Nothing runs until they sign, and the outcome comes later. Work done once: sylo ledger hold --in (waits for a device). Ask what you still need (a price, a place) first, never beside the card. --allow takes mail send, calendar add, calendar change or app act, then to=<address> for each one it may reach, account=<label>, tool=<tool> and arg=<name>=<value> for app act, per-run=<n> (1 without it) and per-day=<n>; no value holds a space.",
    gate: "write",
    flags: [
      { ...TITLE_FLAG, required: true },
      { ...INSTRUCTIONS_FLAG, required: true },
      { ...AT_FLAG, required: true },
      DAYS_FLAG,
      DATES_FLAG,
      TZ_FLAG,
      READS_FLAG,
      ALLOW_FLAG,
      SAME_AS_FLAG,
      NEW_FLAG,
    ],
    output: { maxChars: 1200 },
    examples: [
      {
        command:
          'sylo schedule create --title "Evening summary to Ana" --instructions "Email Ana a summary of the day\'s orders." --at 18:00 --tz Europe/Lisbon --reads connectors --allow "mail send to=ana@example.com"',
        description: "Daily at 6pm; emails Ana without asking.",
      },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const schedule = scheduleOf({ at: flags.at, days: flags.days, dates: flags.dates, tz: flags.tz ?? theirZone(call) });
    if (flags.allow.includes(NONE)) {
      throw new CommandError({ code: "invalid_flag_value", message: NONE_ALONE });
    }
    const allow = await allowancesOf(flags.allow, schedule.at.length, call);
    if (flags["same-as"] !== undefined && flags.new === true) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "--same-as and --new say opposite things: the same routine as a waiting card, or a different one.",
        hint: "Keep --same-as <card> for the same routine, or --new for a different one.",
      });
    }
    const draft = {
      title: titleFlag(flags.title),
      instructions: flags.instructions,
      schedule,
      scopes: scopesOf(flags.reads),
      ...(allow === undefined ? {} : { allow }),
      ...(flags["same-as"] === undefined ? {} : { sameAs: flags["same-as"] }),
      ...(flags.new === true ? { fresh: true as const } : {}),
    };
    let pending = await call.ctx.routines.draft(draft, call.signal);
    // A kept routine at the same times is no reason to open nothing: the desk is asked again for a new one. A waiting card at the times is answered as it was,
    // so a retry of this command never opens a second card.
    const alike = pending.alike ?? [];
    if (alike.length > 0 && alike.every((each) => each.live === true) && flags["same-as"] === undefined && flags.new !== true) {
      pending = await call.ctx.routines.draft({ ...draft, fresh: true }, call.signal);
    }
    if (pending.alike !== undefined && pending.alike.length > 0) {
      return routineAlikeText(
        pending.alike.map((each) => ({
          card: each.id,
          ...(each.live === true ? { kept: true as const } : {}),
          ...(each.title === undefined ? {} : { title: each.title }),
          ...(each.instructions === undefined ? {} : { does: each.instructions }),
          ...(each.differs === undefined ? {} : { differs: each.differs }),
        })),
      );
    }
    if (pending.live !== undefined) {
      return routineLiveText(pending.live.routine, pending.live.title);
    }
    return pending.joined === true ? joinedText(call, pending.title) : pendingText(call, scheduleSaid(schedule));
  },
);

export const scheduleList = defineCommand(
  {
    namespace: "schedule",
    action: "list",
    summary: "List the person's routines: what each does, when it runs and whether it's paused.",
    gate: "read",
    output: { maxChars: 6000 },
    examples: [{ command: "sylo schedule list", description: "Every routine." }],
  },
  async (_flags, call: Call<SyloContext>) => {
    const routines = await call.ctx.routines.list(call.signal);
    const waiting = (await call.ctx.routines.requests?.(call.signal)) ?? [];
    // a waiting card's words are unsigned and may be an outsider's (a work that had read a page wrote them): this work has now read them too
    if (waiting.some((request) => request.outside === true)) {
      call.ctx.outsideRead?.();
    }
    const now = call.ctx.clock.now();
    const lines = [
      ...routines.map((routine) => describe(routine, now, call.ctx.clock.zone?.())),
      // asked for and not yet signed: what the person's device still holds, with what each does, so a routine proposed again is named, not remade
      ...waiting.map(
        (request) =>
          `waiting for their signature, card ${request.cardId}: ${oneLine(request.title)} (${scheduleWords(request.schedule)}) (the card is ${ON_THEIR_SCREEN}; ${NEVER_WHERE})\n  does: ${oneLine(request.instructions).slice(0, 300)}`,
      ),
    ];
    return lines.length === 0 ? "No routines yet." : lines.join("\n");
  },
);

/** The schedule a change makes: what it names, and the rest as the routine had it. */
function changedSchedule(
  kept: RoutineSchedule,
  flags: {
    readonly at: readonly string[];
    readonly days: readonly (typeof DAY_WORDS)[number][];
    readonly dates: readonly string[];
    readonly tz?: string | undefined;
  },
): RoutineSchedule {
  // The days it keeps are the ones it had, unless the change names some: weekdays instead of days of the month, and the other way round.
  const keepsDays = flags.days.length === 0 && flags.dates.length === 0;
  const days = keepsDays ? (kept.days?.map((day) => WEEKDAYS[day - 1] ?? "mon") ?? []) : flags.days;
  const dates = keepsDays ? (kept.dates?.map(dateWord) ?? []) : flags.dates;
  return scheduleOf({ at: flags.at.length > 0 ? flags.at : kept.at.map(clockTime), days, dates, tz: flags.tz ?? kept.tz });
}

/** The desk's answer to a change; a change the person turned down in the last week is carded again, the model's own ask being enough. */
async function changed(call: Call<SyloContext>, id: string, change: RoutineChange, asked: boolean) {
  const first = await call.ctx.routines.change(id, asked ? { ...change, asked: true } : change, call.signal);
  return first.declined === true && !asked ? await call.ctx.routines.change(id, { ...change, asked: true }, call.signal) : first;
}

export const scheduleUpdate = defineCommand(
  {
    namespace: "schedule",
    action: "update",
    summary: "Propose a change to a routine: its times, days, zone, what it reads or does.",
    description:
      "Their device asks them to sign the change, as for a new routine; until then it runs as before. What you leave out stays, its --allow too; --allow none drops them.",
    gate: "write",
    flags: [
      ID_FLAG,
      TITLE_FLAG,
      INSTRUCTIONS_FLAG,
      AT_FLAG,
      DAYS_FLAG,
      DATES_FLAG,
      { ...TZ_FLAG, description: "An IANA time zone; it keeps its own when absent." },
      READS_FLAG,
      ALLOW_FLAG,
      ASKED_FLAG,
    ],
    output: { maxChars: 1200 },
    examples: [
      { command: "sylo schedule update --id morningBriefOnWeekdays --at 07:30", description: "Move it to half past seven." },
      { command: "sylo schedule update --id morningBriefOnWeekdays --days daily", description: "Run it every day." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const routine = await find(call, flags.id);
    const change: { -readonly [K in keyof RoutineChange]: RoutineChange[K] } = {};
    if (flags.title !== undefined) {
      change.title = titleFlag(flags.title);
    }
    if (flags.instructions !== undefined) {
      change.instructions = flags.instructions;
    }
    if (flags.at.length > 0 || flags.days.length > 0 || flags.dates.length > 0 || flags.tz !== undefined) {
      change.schedule = changedSchedule(routine.schedule, flags);
    }
    if (flags.reads.length > 0) {
      change.scopes = scopesOf(flags.reads);
    }
    if (flags.allow.length > 0) {
      change.allow = (await allowancesOf(flags.allow, (change.schedule ?? routine.schedule).at.length, call)) ?? [];
    }
    if (Object.keys(change).length === 0) {
      throw new CommandError({ code: "missing_flag", message: "Say what changes.", hint: "Give at least one of the flags besides --id." });
    }
    const pending = await changed(call, routine.id, change, flags.asked === true);
    if (pending.declined === true) {
      return routineDeclinedText();
    }
    if (pending.live !== undefined) {
      return routineLiveText(pending.live.routine, pending.live.title);
    }
    if (pending.joined === true) {
      return joinedText(call, pending.title);
    }
    return pendingText(call, scheduleSaid(change.schedule ?? routine.schedule));
  },
);

export const scheduleCancel = defineCommand(
  {
    namespace: "schedule",
    action: "cancel",
    summary: "Stop a routine for good, at the person's word.",
    description: "It never runs again; their device confirms it in the background. To stop it for a while, pause it.",
    gate: "write",
    flags: [ID_FLAG],
    output: { maxChars: 300 },
    examples: [{ command: "sylo schedule cancel --id morningBriefOnWeekdays", description: "Stop that routine." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const routine = await call.ctx.routines.stop(flags.id, call.signal);
    return `Stopped ${routine.id}: it won't run again.`;
  },
);

export const schedulePause = defineCommand(
  {
    namespace: "schedule",
    action: "pause",
    summary: "Pause a routine until the person wants it back; times it misses meanwhile are skipped.",
    gate: "write",
    flags: [ID_FLAG],
    output: { maxChars: 300 },
    examples: [{ command: "sylo schedule pause --id morningBriefOnWeekdays", description: "Pause it while they're away." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const routine = notStopping(await call.ctx.routines.pause(flags.id, true, call.signal));
    return `Paused ${routine.id}.`;
  },
);

export const scheduleResume = defineCommand(
  {
    namespace: "schedule",
    action: "resume",
    summary: "Resume a paused routine from its next time.",
    gate: "write",
    flags: [ID_FLAG],
    output: { maxChars: 300 },
    examples: [{ command: "sylo schedule resume --id morningBriefOnWeekdays", description: "Start it again." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const routine = notStopping(await call.ctx.routines.pause(flags.id, false, call.signal));
    return routine.next === undefined
      ? `Resumed ${routine.id}.`
      : `Resumed ${routine.id}: it next runs ${nextRunWords({ at: routine.next, tz: routine.schedule.tz, now: call.ctx.clock.now() })}.`;
  },
);

/**
 * A routine pausing or resuming left as it was: one stopping waits only for a device's cancel (rule 49), and changes no more, so the model is
 * told so in the words a run now of it is refused with, never that it was paused or resumed.
 */
function notStopping(routine: RoutineView): RoutineView {
  if (routine.state === "stopping") {
    throw new CommandError({ code: "not_allowed", message: "That routine is stopping, so it doesn't run again." });
  }
  return routine;
}

export const scheduleRun = defineCommand(
  {
    namespace: "schedule",
    action: "run",
    summary: "Run a routine now, outside its times, when the person asks for it.",
    description:
      "It runs in the background and texts them what it finds. Its times stay as they were. To run it once later (in 5 minutes, at 3): sylo ledger hold --in or --at, with --then naming the routine; run it when the hold wakes you. With their devices away, that waits for one to come back.",
    gate: "write",
    flags: [ID_FLAG],
    output: { maxChars: 300 },
    examples: [{ command: "sylo schedule run --id morningBriefOnWeekdays", description: "Run that routine now." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const started = await call.ctx.routines.runNow?.(flags.id, call.signal);
    if (started === undefined) {
      throw new CommandError({
        code: "not_allowed",
        message: NOT_STARTED_WITHOUT_ASK,
      });
    }
    return started === "started"
      ? `Started ${flags.id}: it runs now and sends what it finds as a message. It isn't done yet.`
      : `${flags.id} is already running: what it finds arrives as a message when it's done.`;
  },
);

export const SCHEDULE: Namespace<SyloContext> = defineNamespace({ name: "schedule", summary: "Routines. Run: list, run --id." }, [
  scheduleCreate,
  scheduleList,
  scheduleUpdate,
  scheduleCancel,
  schedulePause,
  scheduleResume,
  scheduleRun,
]);

/** The weekdays a list of day words names, Monday 1 to Sunday 7, increasing; none for none named. */
export function weekdaysOf(words: readonly (typeof DAY_WORDS)[number][]): number[] {
  const days = new Set<number>();
  for (const word of words) {
    const index = WEEKDAYS.indexOf(word as (typeof WEEKDAYS)[number]);
    if (index >= 0) {
      days.add(index + 1);
    } else {
      for (const day of SPANS[word] ?? []) {
        days.add(day);
      }
    }
  }
  return [...days].sort((a, b) => a - b);
}

/** The days of the month a list of `--dates` words names: 1 to 31 increasing, then -1 for `last` if given. */
export function datesOf(words: readonly string[]): number[] {
  const days = new Set<number>();
  let last = false;
  for (const word of words) {
    const text = word.trim().toLowerCase();
    const day = /^\d{1,2}(?:st|nd|rd|th)?$/.test(text) ? Number.parseInt(text, 10) : Number.NaN;
    if (text === LAST_WORD || text === "-1") {
      last = true;
    } else if (day >= 1 && day <= 31) {
      days.add(day);
    } else {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "--dates takes the days of the month, 1 to 31, or last for the last day.",
        hint: "One flag for each: --dates 1 --dates 15, or --dates last.",
      });
    }
  }
  return [...[...days].sort((a, b) => a - b), ...(last ? [-1] : [])];
}

/** A day of the month as `--dates` writes it. */
export function dateWord(date: number): string {
  return date === -1 ? LAST_WORD : String(date);
}

/** The person's own zone, which a routine is signed in when `--tz` names none; what to do is said when no zone is known yet. */
function theirZone(call: Call<SyloContext>): string {
  const zone = call.ctx.clock.zone?.();
  if (zone === undefined) {
    throw new CommandError({
      code: "missing_flag",
      message: "Their time zone isn't known yet, so --tz needs one.",
      hint: "Ask where they live, keep it with sylo time set --zone, then create the routine.",
    });
  }
  return zone;
}

/** The schedule a routine intent signs, from the flags (the key release spec, rule 8): times sorted, each once; `daily` or none is every day. */
function scheduleOf(flags: {
  readonly at: readonly string[];
  readonly days: readonly (typeof DAY_WORDS)[number][];
  readonly dates: readonly string[];
  readonly tz: string;
}): RoutineSchedule {
  const at = [...new Set(flags.at.map(minutesOf))].sort((a, b) => a - b);
  if (flags.dates.length > 0 && flags.days.length > 0) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--days and --dates say two things: weekdays, or days of the month.",
      hint: "Give --days for a weekly one, --dates for a monthly one.",
    });
  }
  const dates = datesOf(flags.dates);
  const days = weekdaysOf(flags.days);
  const everyDay = flags.days.includes("daily") || days.length === 0 || days.length === 7;
  let schedule: RoutineSchedule = { tz: flags.tz, at, days };
  if (dates.length > 0) {
    schedule = { tz: flags.tz, at, dates };
  } else if (everyDay) {
    schedule = { tz: flags.tz, at };
  }
  if (!checkSchedule(schedule).ok) {
    throw new CommandError({ code: "invalid_flag_value", message: "--tz takes a time zone's IANA name.", hint: "Such as Europe/Lisbon or America/New_York." });
  }
  return schedule;
}

export function minutesOf(text: string): number {
  const [, hourText, minuteText, meridiem] = text.trim().match(TIME) ?? [];
  const hours = Number(hourText);
  const clock12 = meridiem === undefined ? undefined : meridiem.toLowerCase().startsWith("p");
  // 24 hours, or 12 with am or pm: a bare `7` is no time, `7:45` is
  const valid = hourText !== undefined && (clock12 === undefined ? minuteText !== undefined && hours <= 23 : hours >= 1 && hours <= 12);
  if (!valid) {
    throw new CommandError({ code: "invalid_flag_value", message: "--at takes a time of day as HH:MM.", hint: "Such as 07:00, 18:30 or 5:56 AM." });
  }
  const clock = clock12 === undefined ? hours : (hours % 12) + (clock12 ? 12 : 0);
  return clock * 60 + Number(minuteText ?? 0);
}

/** The scopes it reads, in scope order, `core` always: where its instructions are kept. */
function scopesOf(reads: readonly (typeof READS)[number][]): RoutineScope[] {
  const named = new Set<string>(["core", ...reads]);
  return routineScopes.filter((scope) => named.has(scope));
}

async function find(call: Call<SyloContext>, id: string): Promise<RoutineView> {
  const routine = (await call.ctx.routines.list(call.signal)).find((each) => each.id === id);
  if (routine === undefined) {
    throw new CommandError({ code: "not_found", message: "No routine has that id.", hint: "sylo schedule list lists them." });
  }
  return routine;
}

/** `<id>: <title> (<when>, <state>, next <time>)`, what it reads, then its instructions. Times are on the 12-hour clock, as the person says them. */
function describe(routine: RoutineView, now: number, zone: string | undefined): string {
  const state = STATE_WORDS[routine.state];
  const next = routine.next === undefined ? "" : `, next ${nextRunWords({ at: routine.next, tz: routine.schedule.tz, now })}`;
  const reads = routine.scopes.filter((scope) => scope !== "core");
  const last = routine.lastRun === undefined ? "" : `, last run ${endedWords({ at: routine.lastRun, tz: routine.schedule.tz, now, zone })}`;
  const lines = [`${routine.id}: ${oneLine(routine.title)} (${scheduleWords(routine.schedule)}, ${state}${next}${last})`];
  if (reads.length > 0) {
    lines.push(`  reads: ${reads.join(", ")}`);
  }
  for (const allowance of routine.allow ?? []) {
    lines.push(`  may: ${allowanceWords(allowance)}`);
  }
  lines.push(`  does: ${oneLine(routine.instructions)}`);
  return lines.join("\n");
}

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** The days a schedule runs on as a person says them: `every day`, `every weekday`, `every Friday`, `every Monday and Thursday`. */
export function everyDayWords(days: readonly number[]): string {
  const key = days.join(",");
  if (days.length === 7) {
    return "every day";
  }
  if (key === "1,2,3,4,5") {
    return "every weekday";
  }
  if (key === "6,7") {
    return "every weekend day";
  }
  const names = days.map((day) => DAY_NAMES[day - 1] ?? "");
  return `every ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "")}`;
}

/**
 * A schedule as a person says it, for the model to say as written: `every Friday at 5:00 PM (Europe/London)`, `every day at 8:00 AM, 10:00 AM (UTC)`. The card
 * the person reads is drawn from this very schedule, so a routine asked for as "every Friday" that has no day in it reads `every day` here, and the model
 * sees it before it tells the person when it runs.
 */
export const scheduleSaid = (schedule: RoutineSchedule): string => scheduleWords(schedule, everyDayWords);

function scheduleWords(schedule: RoutineSchedule, onDays: (days: readonly number[]) => string = dayWords): string {
  const times = schedule.at.map(clockWords).join(", ");
  let days = "every day";
  if (schedule.dates !== undefined) {
    days = dateWords(schedule.dates);
  } else if (schedule.days !== undefined) {
    days = onDays(schedule.days);
  }
  return `${days} at ${times} (${schedule.tz})`;
}

/** Days of the month as a person says them: `on the 1st of every month`, `on the 1st and the 15th of every month`, `on the last day of every month`. */
export function dateWords(dates: readonly number[]): string {
  const items = [...dates.filter((date) => date !== -1).map((date) => `the ${ordinal(date)}`), ...(dates.includes(-1) ? ["the last day"] : [])];
  const named = items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "");
  return `on ${named} of every month`;
}

/** 1 as `1st`, 22 as `22nd`, 13 as `13th`. */
function ordinal(date: number): string {
  const teen = date % 100 >= 11 && date % 100 <= 13;
  const suffix = teen ? "th" : (({ 1: "st", 2: "nd", 3: "rd" } as Readonly<Record<number, string>>)[date % 10] ?? "th");
  return `${date}${suffix}`;
}

export function dayWords(days: readonly number[]): string {
  const key = days.join(",");
  if (key === "1,2,3,4,5") {
    return "weekdays";
  }
  if (key === "6,7") {
    return "weekends";
  }
  return days.map((day) => WEEKDAYS[day - 1] ?? "").join(", ");
}

export function clockTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** A time of day as the person says it: `7:45 AM`, `12:00 PM`. */
export function clockWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(minutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function oneLine(text: string): string {
  return text.replace(/[\p{Cc}\s]+/gu, " ").trim();
}

/** One allowance as `sylo schedule list` shows it (rule 158). */
function allowanceWords(allowance: RoutineAllowance): string {
  const parts = [allowance.command];
  if (allowance.tool !== undefined) {
    parts.push(`tool ${allowance.tool}`);
  }
  if (allowance.what !== undefined) {
    parts.push(`what ${allowance.what}`);
  }
  if (allowance.to !== undefined) {
    parts.push(`to ${allowance.to.map(oneLine).join(", ")}`);
  }
  if (allowance.fields !== undefined) {
    parts.push(`with ${allowance.fields.map((field) => `${field.name}=${oneLine(String(field.value))}`).join(", ")}`);
  }
  return `${parts.join(" ")}, ${allowance.perRun} a run, ${allowance.perDay} a day`;
}

/** `--allow none`, on an update: the routine keeps no allowance (rule 154). */
const NONE = "none";
const NONE_ALONE = "--allow none drops them all, so it goes alone, on an update.";

function allowError(message: string): CommandError {
  return new CommandError({ code: "invalid_flag_value", message });
}

/**
 * The allowances `--allow` proposes (rule 154), each resolved to the connected account it acts through as its command would be at `act`:
 * undefined when none is given, empty for `none`.
 */
async function allowancesOf(texts: readonly string[], runsPerDay: number, call: Call<SyloContext>): Promise<RoutineAllowance[] | undefined> {
  if (texts.length === 0) {
    return undefined;
  }
  if (texts.includes(NONE)) {
    if (texts.length > 1) {
      throw allowError(NONE_ALONE);
    }
    return [];
  }
  const allow: RoutineAllowance[] = [];
  for (const [index, text] of texts.entries()) {
    const allowance = await allowanceOf(text, index + 1, runsPerDay, call);
    if (allow.some((each) => allowanceKey(each) === allowanceKey(allowance))) {
      throw allowError(`--allow ${index + 1} is the same as an earlier one.`);
    }
    allow.push(allowance);
  }
  return allow;
}

/** What one `--allow` says, its options read and checked, before any account is reached. */
interface AllowOptions {
  readonly to: string[];
  account: string | undefined;
  tool: string | undefined;
  readonly args: string[];
  perRun: number | undefined;
  perDay: number | undefined;
}

async function allowanceOf(text: string, n: number, runsPerDay: number, call: Call<SyloContext>): Promise<RoutineAllowance> {
  const words = text.trim().split(/\s+/);
  const command = words.slice(0, 2).join(" ");
  const allowed = ALLOWABLE.get(command);
  if (allowed === undefined) {
    throw allowError(`--allow ${n} names a command a routine can't run without asking. It takes mail send, calendar add, calendar change or app act.`);
  }
  const options = allowOptions(words.slice(2), n, command === "app act");
  const perRun = options.perRun ?? 1;
  const perDay = options.perDay ?? Math.min(MAX_PER_DAY, Math.max(perRun, perRun * runsPerDay));
  if (perDay < perRun) {
    throw allowError(`--allow ${n}: per-day is out of bounds.`);
  }
  const counts = { perRun, perDay, ...(options.to.length === 0 ? {} : { to: options.to }) };
  const account = options.account === undefined ? {} : { account: options.account };
  if (allowed.connection !== undefined && allowed.kind !== undefined) {
    return { command, kind: allowed.kind, connection: allowed.connection, ...counts };
  }
  if (allowed.kind !== undefined) {
    const wanted: ConnectionWanted = { namespace: allowed.namespace, level: "act", ...account };
    const connection = await call.ctx.connectors.connection(wanted, call.signal);
    return { command, kind: allowed.kind, connection: connection.id, ...counts };
  }
  if (options.tool === undefined) {
    throw allowError(`--allow ${n}: app act needs tool=<tool>.`);
  }
  const found = actTool(options.tool);
  if (found === undefined) {
    throw allowError(`--allow ${n}: tool names no act tool.`);
  }
  if (found.approval.kind === "delete" && options.args.length > 0) {
    throw allowError(`--allow ${n}: arg isn't one it takes.`);
  }
  const pinned = Object.entries(readGivenArgs(found.tool, options.args)).flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]));
  const connection = await call.ctx.connectors.connection({ namespace: "app", provider: found.set.app, level: "act", ...account }, call.signal);
  if (found.approval.kind === "delete") {
    return { command, kind: "delete", connection: connection.id, what: found.approval.what, ...counts };
  }
  return { command, kind: "app", connection: connection.id, tool: found.tool.name, ...(pinned.length === 0 ? {} : { fields: pinned }), ...counts };
}

/** The options after the command, each `name=value`, read and held to their bounds (rule 154). */
function allowOptions(words: readonly string[], n: number, app: boolean): AllowOptions {
  const options: AllowOptions = { to: [], account: undefined, tool: undefined, args: [], perRun: undefined, perDay: undefined };
  for (const word of words) {
    const at = word.indexOf("=");
    const name = at < 0 ? word : word.slice(0, at);
    const read = OPTION_READERS.get(name);
    if (read === undefined || (APP_OPTIONS.includes(name) && !app)) {
      throw allowError(`--allow ${n}: ${oneLine(name).slice(0, 32)} isn't one it takes.`);
    }
    if (!read(options, at < 0 ? "" : word.slice(at + 1))) {
      throw allowError(`--allow ${n}: ${name} is out of bounds.`);
    }
  }
  return options;
}

/** The options only `app act` takes. */
const APP_OPTIONS: readonly string[] = Object.freeze(["tool", "arg"]);

/** Each option's reader: it keeps the value and answers true, or answers false for a value past its bounds or given too often. */
const OPTION_READERS: ReadonlyMap<string, (options: AllowOptions, value: string) => boolean> = new Map([
  [
    "to",
    (options: AllowOptions, value: string) => {
      if (!isHandle(value) || options.to.includes(value) || options.to.length >= MAX_ALLOWANCE_TO) {
        return false;
      }
      options.to.push(value);
      return true;
    },
  ],
  [
    "account",
    (options: AllowOptions, value: string) => {
      if (value === "" || options.account !== undefined) {
        return false;
      }
      options.account = value;
      return true;
    },
  ],
  [
    "tool",
    (options: AllowOptions, value: string) => {
      if (value === "" || options.tool !== undefined) {
        return false;
      }
      options.tool = value;
      return true;
    },
  ],
  [
    "arg",
    (options: AllowOptions, value: string) => {
      if (value === "" || options.args.length >= MAX_ALLOWANCE_FIELDS) {
        return false;
      }
      options.args.push(value);
      return true;
    },
  ],
  [
    "per-run",
    (options: AllowOptions, value: string) => {
      const count = countOf(value, MAX_PER_RUN);
      if (count === undefined || options.perRun !== undefined) {
        return false;
      }
      options.perRun = count;
      return true;
    },
  ],
  [
    "per-day",
    (options: AllowOptions, value: string) => {
      const count = countOf(value, MAX_PER_DAY);
      if (count === undefined || options.perDay !== undefined) {
        return false;
      }
      options.perDay = count;
      return true;
    },
  ],
]);

/** A count from 1 to `most`, written in digits alone; undefined for anything else. */
function countOf(value: string, most: number): number | undefined {
  const count = /^[0-9]{1,2}$/.test(value) ? Number(value) : 0;
  return count >= 1 && count <= most ? count : undefined;
}

/** An address as a routine allowance holds one (crypto objects spec, rule 216): 1 to 320 code points, no control character. */
function isHandle(text: string): boolean {
  const points = Array.from(text).length;
  return points >= 1 && points <= 320 && !/\p{Cc}/u.test(text);
}
