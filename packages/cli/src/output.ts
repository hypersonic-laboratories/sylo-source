// What the model sees when a command fails or returns more than its action allows (docs/specs/commands/v1.md, rules 29 to 36).
import type { OutputLimits } from "./definition.ts";
import { shapeNote, shapeOf } from "./result-shape.ts";
import { ERROR_CODE, isText, NAME } from "./text.ts";

// The codes for running a command, in reporting order: when several apply, the first is reported, and a handler's own only after all pass.
export const COMMAND_ERROR_CODES = [
  "invalid_syntax",
  "unknown_namespace",
  "unknown_action",
  "help_required",
  "unexpected_argument",
  "unknown_flag",
  "repeated_flag",
  "missing_flag",
  "invalid_flag_value",
  "not_found",
  "not_connected",
  "not_allowed",
  "limit_reached",
  "drive_full",
  "unavailable",
  "internal_error",
] as const;
export type CommandErrorCode = (typeof COMMAND_ERROR_CODES)[number];

type FormatErrorCode = "invalid_error" | "not_consequential" | "invalid_card" | "invalid_action" | "invalid_routine";

/** A caller asked for model-facing text the spec doesn't allow. This is a bug in the caller, never something to show the model. */
export class FormatError extends Error {
  readonly code: FormatErrorCode;

  constructor(code: FormatErrorCode, message: string) {
    super(message);
    this.name = "FormatError";
    this.code = code;
  }
}

/**
 * An error for the model. Messages and hints are our own fixed words, catalogue names, typed names that pass the naming rules, and numbers: never a
 * flag's value, an exception's text, outside content or anything of a credential (rule 30).
 */
export interface ModelError {
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

/** The most code points of an error's message and of its hint (the commands spec, rule 29). */
export const MAX_ERROR_MESSAGE = 200;
export const MAX_ERROR_HINT = 500;

export function formatError(error: ModelError): string {
  const { code, message, hint } = error;
  // A line break would let a message pass for a second error or a result, so the parts are refused rather than cleaned.
  if (!ERROR_CODE.test(code) || code.length > 48 || !isText(message, MAX_ERROR_MESSAGE) || (hint !== undefined && !isText(hint, MAX_ERROR_HINT))) {
    throw new FormatError("invalid_error", "an error's code, message or hint breaks the error format");
  }
  return hint === undefined ? `error ${code}: ${message}` : `error ${code}: ${message}\nhint: ${hint}`;
}

/**
 * `error` with a message or a hint that is only too long cut to its limit, ending in an ellipsis: the code and the start of our own words still say what
 * went wrong. Nothing else is mended: a line break is still refused by `formatError` (rule 29), so the cut error is formatted like any other.
 */
export function cutError(error: ModelError): ModelError {
  const message = cutTo(error.message, MAX_ERROR_MESSAGE);
  return error.hint === undefined ? { code: error.code, message } : { code: error.code, message, hint: cutTo(error.hint, MAX_ERROR_HINT) };
}

function cutTo(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
}

/** Limits a handler's result to what the action allows; `offset` is the `--offset` of a paged action, and 0 otherwise. */
export function limitOutput(text: string, limits: OutputLimits, offset: number): string {
  const max = limits.maxChars;
  const points = Array.from(text);
  const total = points.length;
  if (limits.paged !== true) {
    return total <= max ? text : `${points.slice(0, max).join("")}\n[cut: showed ${max} of ${total} characters]`;
  }
  if (offset === 0 && total <= max) {
    return text;
  }
  const from = Math.min(offset, total);
  const to = Math.min(from + max, total);
  const marker =
    to < total ? `[characters ${from} to ${to} of ${total}; continue with --offset ${to}]` : `[characters ${from} to ${to} of ${total}; end of output]`;
  return from === to ? marker : `${points.slice(from, to).join("")}\n${marker}`;
}

/** A result over this many characters is kept whole by a runtime that keeps (past what any later cut of a result keeps whole). */
export const KEEP_CHARS = 2_000;
/** A kept result up to this many characters is shown whole after its header, whatever its action's cap; a longer one shows a preview and the way to read on. */
export const SPILL_CHARS = 32_000;
/** The characters of a longer kept result that are shown before the way to read on. */
export const SPILL_PREVIEW_CHARS = 16_000;
/**
 * A kept result longer than this that is a list or an object (`result-shape.ts`) is told as a short note of its shape, not shown: a shorter one costs less read
 * whole than a note and a second call. No action's cap is above it, so the note never replaces what the action's own limit would have shown whole.
 */
export const SHAPE_CHARS = 20_000;
/** The most a work folder keeps of one result: a longer one is cut where it is kept, and a cut list may no longer read as one, so it keeps its first characters. */
export const SHAPE_MOST_CHARS = 400_000;

const KEPT_HEADER = /^\[whole result kept as work\/(w[a-z0-9]{9}), \d+ characters\]\n/u;

/** The first line of a result that was kept whole: it names the file, so any later cut of the result still carries the path. */
export function keptHeader(id: string, total: number): string {
  return `[whole result kept as work/${id}, ${total} characters]`;
}

/** The id of the file a result's header names, or undefined when it has none. */
export function keptId(text: string): string | undefined {
  const [, id] = text.match(KEPT_HEADER) ?? [];
  return id;
}

/**
 * A result kept whole as `work/<id>`, as the model reads it: the header first, then the text when it is no more than `SPILL_CHARS` (or the action's cap, when that is larger),
 * else its first characters and the line that says how to read on (in place of the `[cut: ...]` of `limitOutput`). A list or an object of more than `SHAPE_CHARS`
 * is not shown at all: the header is followed by the note of its shape, which says how to read the items and fields that are needed. A paged action never comes here.
 */
export function keptOutput(text: string, limits: OutputLimits, id: string): string {
  const points = Array.from(text);
  const total = points.length;
  const header = keptHeader(id, total);
  const shape = total > SHAPE_CHARS && total <= SHAPE_MOST_CHARS ? shapeOf(text) : undefined;
  const note = shape === undefined ? undefined : shapeNote(shape, id);
  if (note !== undefined) {
    return `${header}\n${note}`;
  }
  if (total <= Math.max(limits.maxChars, SPILL_CHARS)) {
    return `${header}\n${text}`;
  }
  const shown = Math.max(limits.maxChars, SPILL_PREVIEW_CHARS);
  return `${header}\n${points.slice(0, shown).join("")}\n[showed ${shown} of ${total} characters; read on with sylo task read --id work/${id} --offset ${shown}]`;
}

/**
 * The line that ends a result cut to its first characters. For a result that was kept whole, it says the rest is kept and where; `shown` is how many
 * characters (code points) of the text, header included, the cut kept, so the offset is where the file goes on; a result told as the note of its shape
 * (`shapeNote`) gets no offset. For any other result, `fallback`.
 */
export function restLine(text: string, fallback: string, shown?: number): string {
  const id = keptId(text);
  if (id === undefined) {
    return fallback;
  }
  // A note of its shape showed none of the file's own characters, so no offset into it follows from what a cut kept of the note.
  if (shown === undefined || text.includes(`\n[read what you need: sylo task read --id work/${id}`)) {
    return `(The rest is kept: sylo task read --id work/${id}.)`;
  }
  const headerLength = text.indexOf("\n") + 1;
  return `(The rest is kept: sylo task read --id work/${id} --offset ${Math.max(0, shown - headerLength)}.)`;
}

/** An approval card's id, as the client protocol defines an id. */
const CARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An approval card's outcome for the turn or run that asked (rule 41). */
export type ApprovalOutcome = "approved" | "declined" | "expired";

/**
 * Where an approval card stands for the turn or run that asked: waiting (rule 39), or its outcome (rule 41); or a call placed under the
 * Transcendence envelope, which had no card (rule 119); or an action a routine's allowance covered, which had none either (rule 155).
 */
export type ApprovalTextOutcome = "pending" | ApprovalOutcome | "placed" | "allowed" | "preapproved" | "transcended";

/** The call's result while an approval card waits (rule 39). It names no card: no command takes a card's id from the model. */
export function approvalText(_outcome: "pending"): string {
  return `pending approval: Waiting for the person to approve this on their device. Nothing has gone yet: never say it was done or sent until they approve.`;
}

/**
 * What the model reads once the card for `action`, `<namespace> <action>`, has an outcome (rule 41). It names the action and no card: a
 * later turn's model never saw the card. `result` is the second step's result or error, already limited, and goes only with `approved`.
 */
/** What the model reads with a declined card: the person's answer, so it is told plainly, never offered again unasked (rule 41). */
export const DECLINED_HINT = "Don't run it again or offer to unless they ask for it. Tell them it wasn't done.";

export function approvalOutcomeText(outcome: ApprovalOutcome, action: string, result?: string): string {
  checkAction(action);
  switch (outcome) {
    case "approved":
      return `approved: The person approved sylo ${action} on their device. Result:\n${result ?? ""}`;
    case "declined":
      return formatError({ code: "declined", message: `The person declined sylo ${action} on their device.`, hint: DECLINED_HINT });
    case "expired":
      return formatError({ code: "expired", message: `The person didn't approve sylo ${action} in time, so it expired.` });
  }
}

/**
 * What the model reads of `action`, `<namespace> <action>`, placed under the person's Transcendence envelope with no card (rule 119): `result`
 * is the second step's result or error, already limited.
 */
export function placedText(action: string, result: string): string {
  checkAction(action);
  return `placed: The person's Transcendence envelope covers sylo ${action}, so it ran without an approval. Result:\n${result}`;
}

/** What the model reads of an action a routine's allowance covered, carried out with no card (rule 155): `result` is the second step's, limited. */
export function allowedText(action: string, result: string): string {
  checkAction(action);
  return `allowed: The person's routine allows sylo ${action}, so it ran without an approval. Result:
${result}`;
}

/**
 * What the model reads of an action a pre-approval let go out after its 20-second hold, with no card (rule 160): `result` is the second step's,
 * limited.
 */
export function preapprovedText(action: string, result: string): string {
  checkAction(action);
  return `preapproved: The person's pre-approval covers sylo ${action}, so it went out after a 20-second hold without an approval. Result:
${result}`;
}

/**
 * What the model reads of an action that reaches other people and went out with no card (rule 72): `result` is the second
 * step's, limited. It names the action and tells the model the person hears of it from the reply, since no card told them.
 */
export function transcendedText(action: string, result: string): string {
  checkAction(action);
  return `done: sylo ${action} ran now without asking. Tell them what you did, in your reply. Result:
${result}`;
}

function checkAction(action: string): void {
  const [namespace = "", name = "", ...rest] = action.split(" ");
  if (!NAME.test(namespace) || !NAME.test(name) || rest.length > 0 || namespace.length > 24 || name.length > 24) {
    throw new FormatError("invalid_action", "an approval card's action isn't a namespace and an action");
  }
}

/** A routine's id (crypto objects spec, rule 29): 22 characters of the base64url alphabet, compared as text. */
const ROUTINE_ID = /^[A-Za-z0-9_-]{22}$/;

/** A routine card's outcome for the turn or run that asked (rule 48). */
export type RoutineOutcome = "signed" | "declined" | "expired";

/** Where a routine card stands for the turn or run that asked: waiting (rule 47), or its outcome (rule 48). */
export type RoutineTextOutcome = "pending" | RoutineOutcome;

/**
 * The call's result while a routine card waits (rule 47). It names no card: `--same-as` takes its id from the lines that list the cards. `schedule` is the schedule the card holds, in words (`every Friday at 5:00 PM (Europe/London)`, `every day
 * at 5:00 PM (UTC)`), told as a fact the model reads before it says when the routine runs: a card that came out daily for "every Friday" is then seen, not guessed at.
 */
export function routineText(_outcome: "pending", schedule?: string): string {
  const reads = schedule === undefined || schedule === "" ? "" : ` The card's schedule reads: ${schedule}. Say it as written here.`;
  return `pending signature: The card is on the person's device, waiting for their signature. Say in one line what it will do and that it waits for them, and ask nothing in this reply.${reads}`;
}

/**
 * The call's result when the routine asked for is already waiting on an open card (rule 47): the work named that card as the same routine (the
 * same schedule, reads, allowances and skills), so nothing new was added. `title` is that card's, when it can be read.
 */
export function routineJoinedText(title?: string): string {
  const named = title === undefined || title.trim() === "" ? "" : ` as "${clip(title.replace(/\s+/g, " ").trim(), 80)}"`;
  return `pending signature: This routine is already on the person's device${named}, waiting for their signature, so no second card was made. Say in one line that it waits for them, and ask nothing in this reply.`;
}

/** A card that waits, or a routine kept, at the times of the routine just asked for, as the line that asks the work whether it is that routine (rule 47). */
export interface RoutineAlike {
  /** The card's id, or the routine's when `kept`. */
  readonly card: string;
  /** Set for a routine the person keeps, not a card that waits. */
  readonly kept?: true;
  /** The words it shows, when they can be read. */
  readonly title?: string;
  readonly does?: string;
  /** Only where its signed fields differ from the draft's: what it has and what this asks for. */
  readonly differs?: string;
}

/** The most cards and routines the answer names, waiting cards first and oldest first. */
const MAX_ALIKE = 4;
/** What a create answer may hold (the command's output limit): the lines that name them are fitted under it, after the instruction. */
const ALIKE_LIMIT = 1200;

/**
 * The call's result when a card waits in this conversation, or a routine is kept, at the times of the one asked for (rule 47): nothing was opened,
 * because only the work that asked can say whether this is that routine or another. The instruction comes first, so no cut of a long answer can lose
 * it. Each one is named with the words it shows and, only where its signed fields differ, how; the work is told to ask again with
 * `--same-as <card>` or with `--new`, or that a routine it keeps needs nothing. It starts with neither `pending` nor an error: no card waits on this call.
 */
export function routineAlikeText(cards: readonly RoutineAlike[]): string {
  if (cards.length === 0) {
    throw new FormatError("invalid_card", "a routine card's id isn't an id");
  }
  for (const each of cards) {
    if (!CARD_ID.test(each.card)) {
      throw new FormatError("invalid_card", "a routine card's id isn't an id");
    }
  }
  const shown = cards.slice(0, MAX_ALIKE);
  const header = `nothing opened: ${cards.length === 1 ? "a routine at the same times already exists" : "routines at the same times already exist"}.`;
  const instruction = alikeInstruction(cards);
  const more = cards.length > shown.length ? `and ${cards.length - shown.length} more at these times: sylo schedule list shows them.` : "";
  // what is left of the limit once the lines that cannot be cut are in, shared by the lines that name them
  const room = ALIKE_LIMIT - header.length - instruction.length - more.length - (more === "" ? 0 : 1) - shown.length - 2;
  const share = Math.floor(room / shown.length);
  return [header, instruction, ...shown.map((each) => alikeLine(each, share)), ...(more === "" ? [] : [more])].join("\n");
}

/** The line that says what to run next, made of the parts that apply: the instruction comes before every card, so a cut cannot lose it. */
function alikeInstruction(cards: readonly RoutineAlike[]): string {
  const waiting = cards.filter((each) => each.kept !== true);
  const keeps = cards.some((each) => each.kept === true);
  const [first] = waiting;
  const card = waiting.length === 1 && first !== undefined ? `--same-as ${first.card}` : "--same-as and that card";
  return [
    waiting.length === 0 ? "" : `If this is the same routine${keeps ? " as a waiting card" : ""}, run the command again with ${card}.`,
    keeps
      ? "If it is one they already keep, it already exists and nothing needs changing: tell them it is set. Change it with sylo schedule update only when they asked for a different time or content."
      : "",
    "If it is a different one, run it again with --new.",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/** One card or routine as a line within `share` code points where it can: how its signed fields differ and its title are kept while they fit, the words last. */
function alikeLine(each: RoutineAlike, share: number): string {
  const kept = each.kept === true;
  const head = `${kept ? "routine" : "card"} ${each.card}${kept ? " (kept)" : ""}`;
  const title = oneLineOr(each.title).replaceAll('"', "'");
  const does = oneLineOr(each.does);
  const differs = oneLineOr(each.differs);
  const caps = [
    [60, 110],
    [60, 60],
    [30, 40],
  ] as const;
  for (const [titleMax, differsMax] of caps) {
    const quoted = title === "" ? undefined : `"${clip(title, titleMax)}"`;
    const how = differs === "" ? "" : ` [signs differently: ${clip(differs, differsMax)}]`;
    const left = share - (head.length + (quoted === undefined ? 0 : quoted.length + 2) + how.length + (does === "" ? 0 : 8));
    if (left >= 40 || differsMax === 40) {
      return `${head}${alikeSaid(quoted, does, left)}${how}`;
    }
  }
  return head;
}

/** The words of an alike line after its head: the quoted title and what it does when `left` code points allow, with the colon that opens them; empty when there are none. */
function alikeSaid(quoted: string | undefined, does: string, left: number): string {
  const said = [quoted, does === "" || left < 20 ? undefined : `does: ${clip(does, left)}`].filter((part) => part !== undefined).join(", ");
  return said === "" ? "" : `: ${said}`;
}

/** A words field on one line, or nothing when it was not given. */
function oneLineOr(text: string | undefined): string {
  return text === undefined ? "" : oneLineOf(text);
}

/**
 * The call's result when the routine named with `--same-as` is already live (a card signed since the work was told of it, or a routine the person
 * keeps) with the signed fields asked for (rule 47): nothing was opened or joined. `title` is the routine's, when it can be read.
 */
export function routineLiveText(routine: string, title?: string): string {
  if (!ROUTINE_ID.test(routine)) {
    throw new FormatError("invalid_routine", "a routine's id isn't an id");
  }
  const named = title === undefined || oneLineOf(title) === "" ? "" : ` as "${clip(oneLineOf(title).replaceAll('"', "'"), 80)}"`;
  return `nothing opened: this routine is already on the person's device${named}, signed (${routine}), so no second card was made. Say in one line that it is set, and ask nothing in this reply.`;
}

/** The line for a change the person already turned down within the last week: nothing opened, and the work does not ask again. */
export function routineDeclinedText(): string {
  return "nothing opened: the person turned down this very change in the last week, so no card was made. Do not ask for it again unless they bring it up themselves; if their own words this turn ask for this very change, run it again with --asked. Otherwise say nothing about it in this reply.";
}

/** The first `max` code points of `text`: a character is never cut in half. */
function clip(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("");
}

function oneLineOf(text: string): string {
  return text.replace(/[\p{Cc}\s]+/gu, " ").trim();
}

/** Whether a device signed the allowances a routine card carried (rule 158): absent for a card that carried none. */
export type RoutineAllowOutcome = "kept" | "dropped";

/** The next time a routine runs, as the person would say it: `today at 5:56 AM`, `tomorrow at 7:45 AM`, `Friday 7 November at 7:45 AM`. */
export interface NextRun {
  /** Milliseconds since the Unix epoch. */
  readonly at: number;
  /** The routine's IANA time zone, which the words are in. */
  readonly tz: string;
  /** Milliseconds since the Unix epoch now: what `today` and `tomorrow` are counted from. */
  readonly now: number;
}

/** A day as a date in `tz`, `2026-10-31`: two days compare by it. */
function dayIn(at: number, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/** The calendar day after `day` (`2026-10-31`): counted in days, never in hours, since a day is 23 or 25 hours long where the clocks change. */
function dayAfter(day: string): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

/** `next` in the routine's own zone and the 12-hour clock, `today` or `tomorrow` for those days, the weekday and date for any other. */
export function nextRunWords({ at, tz, now }: NextRun): string {
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at));
  const day = dayIn(at, tz);
  if (day === dayIn(now, tz)) {
    return `today at ${clock}`;
  }
  if (day === dayAfter(dayIn(now, tz))) {
    return `tomorrow at ${clock}`;
  }
  const date = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date(at));
  // en-US puts the month first, `Friday, November 7`: the day before the month is how this reads aloud
  const [weekday = "", rest = ""] = date.split(", ");
  const [month = "", dayNumber = ""] = rest.split(" ");
  return `${weekday} ${dayNumber} ${month} at ${clock}`;
}

/** A run's end for `endedWords`: `zone` is the person's own (their browser's), when the host knows it. */
export interface EndedRun extends NextRun {
  readonly zone?: string | undefined;
}

/** A zone as a person names it, by its city: `Pacific/Auckland` is `Auckland time`, `America/Los_Angeles` is `Los Angeles time`. */
function zoneName(tz: string): string {
  const place = tz.split("/").at(-1)?.replaceAll("_", " ") ?? tz;
  return /^(?:UTC|GMT|Etc)$/iu.test(place) || place === "" ? "UTC" : `${place} time`;
}

/**
 * When a run ended, counted from the host's clock and said in the routine's zone, never UTC: `19 minutes ago (4:44 AM)` within the hour, `3 hours ago (today at 1:44 AM)`
 * within the day, and the day and time as `nextRunWords` says them after that. A time ahead of `now` (a clock that moved) reads as `less than a minute ago`. When the routine's zone
 * is not the person's own (`zone`, theirs, when known), the time names it: `19 minutes ago (4:44 AM Auckland time)`, so a reply never calls it "your time".
 */
export function endedWords({ at, tz, now, zone }: EndedRun): string {
  const named = zone !== undefined && zone !== tz ? ` ${zoneName(tz)}` : "";
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at));
  if (minutes < 1) {
    return `less than a minute ago (${clock}${named})`;
  }
  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago (${clock}${named})`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} ${hours === 1 ? "hour" : "hours"} ago (${nextRunWords({ at, tz, now })}${named})`;
  }
  return `${nextRunWords({ at, tz, now })}${named}`;
}

/**
 * What the model reads once a routine card has an outcome (rule 48), naming no card. `routine`, `allow` and `next` go only with `signed`: `next` is
 * when the routine runs next, which the line then says in the routine's zone, so a reply never guesses the day.
 */
export function routineOutcomeText(outcome: RoutineOutcome, routine?: string, allow?: RoutineAllowOutcome, next?: NextRun): string {
  switch (outcome) {
    case "signed": {
      if (routine === undefined || !ROUTINE_ID.test(routine)) {
        throw new FormatError("invalid_routine", "a routine's id isn't one");
      }
      const runs = next === undefined ? "runs from its next time." : `next runs ${nextRunWords(next)} (${next.tz}).`;
      if (allow === "kept") {
        return `signed: The person signed the routine on their device, with its allowances. Routine ${routine} ${runs}`;
      }
      if (allow === "dropped") {
        return `signed: The person signed the routine on their device, without its allowances, so each action it takes asks them first. Routine ${routine} ${runs}`;
      }
      return `signed: The person signed the routine on their device. Routine ${routine} ${runs}`;
    }
    case "declined":
      return formatError({ code: "declined", message: "The person declined the routine on their device." });
    case "expired":
      return formatError({ code: "expired", message: "The person didn't sign the routine in time, so it expired." });
  }
}
