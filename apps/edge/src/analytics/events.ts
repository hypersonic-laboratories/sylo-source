// The only place an anonymous product count is made. An event is one of a closed set of names whose every field is an enum or a number, so nothing that
// names a person (an id, an address, a word they wrote, a shop, a page) has a field to travel in: the type refuses it at compile time and `encode` drops
// any value outside the set at run time. Each count is one Analytics Engine data point of a fixed shape (see `encode`).
import { catalogueCommands } from "@sylo/cli/catalog";
import { COMMAND_ERROR_CODES } from "@sylo/cli/output";
import { connectorFor } from "@sylo/connectors/providers";
import type { RunOutcome } from "@sylo/loop/agent-run";
import type { CommandReport } from "@sylo/loop/sylo-tool";
import { runOutcomes, type SparksCategory, sparksCategories } from "@sylo/protocol/client/frames";
import { PLAN_IDS, type PlanId } from "../sparks.ts";

export const MESSAGE_SOURCES = ["person", "sylo"] as const;
export const TASK_KINDS = ["task", "import", "browser", "coding"] as const;
export const CALL_PLACED_UNDER = ["approval", "envelope"] as const;
/** The bucket of a payment's amount, in the payment's own currency: under 10, 10 to 50, 50 to 200, 200 to 1000, 1000 and more. */
export const AMOUNT_BUCKETS = ["<10", "10-50", "50-200", "200-1000", "1000+"] as const;
/** How long a connection lasted, in minutes: under 1, 1 to 5, 5 to 15, 15 to 60, 60 and more. */
export const DURATION_BUCKETS = ["<1m", "1-5m", "5-15m", "15-60m", "60m+"] as const;
export const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CHF", "SEK", "NOK", "DKK", "NZD", "MXN", "BRL", "INR", "KRW", "CNY", "other"] as const;
/** One account's day of paid work, in cents: none, under 1, 1 to 10, 10 to 50, 50 to 200, 200 to 1000, 1000 and more. */
export const SPEND_BANDS = ["0", "<1c", "1-10c", "10-50c", "50-200c", "200-1000c", "1000c+"] as const;
/** The messages the person sent in a day: none, 1 to 5, 6 to 20, 21 to 100, 100 and more. */
export const MESSAGE_BANDS = ["0", "1-5", "6-20", "21-100", "100+"] as const;
/** The tasks begun in a day: none, 1 to 2, 3 to 10, more than 10. */
export const TASK_BANDS = ["0", "1-2", "3-10", "10+"] as const;
/** What kind of client opened a connection: its `hello.client` name's family, which the clients already send. */
export const CLIENT_KINDS = ["app", "store", "terminal", "other", "unknown"] as const;

/** How a turn ended: every word of the loop's `RunOutcome`. */
export const TURN_OUTCOMES = ["done", "stopped", "step_cap", "cost_ceiling", "failed", "yielded", "paused"] as const satisfies readonly RunOutcome[];
/** Why the model's last reply stopped, as pi says it; `none` when no reply came, `other` for a word pi adds later. */
export const STOP_REASONS = ["stop", "toolUse", "length", "error", "aborted", "none", "other"] as const;
/** What answered a turn: the family of Sylo's turn model, the person's own model, the Uncensored model, or `other`. Never a model id. */
export const TURN_MODELS = ["deepseek-v4.1-flash", "gpt-oss-120b", "own", "uncensored", "other"] as const;
/** A turn's model calls: none, 1, 2 to 3, 4 to 7, 8 to 15, 16 and more. */
export const STEP_BUCKETS = ["0", "1", "2-3", "4-7", "8-15", "16+"] as const;
/** A turn's commands that ran, or that failed: none, 1, 2 to 3, 4 to 7, 8 and more. */
export const COMMAND_COUNT_BUCKETS = ["0", "1", "2-3", "4-7", "8+"] as const;
/** How long a whole turn took: under 2 s, 2 to 5 s, 5 to 15 s, 15 to 60 s, 1 to 5 minutes, 5 minutes and more. */
export const TURN_DURATION_BUCKETS = ["<2s", "2-5s", "5-15s", "15-60s", "1-5m", "5m+"] as const;
/** How long after the person's message the turn first showed a word or a status: none shown, under 1 s, 1 to 3 s, 3 to 10 s, 10 s and more. */
export const FIRST_BUCKETS = ["none", "<1s", "1-3s", "3-10s", "10s+"] as const;
/** How a command ended (`CommandReport.outcome`). */
export const COMMAND_OUTCOMES = ["ran", "help", "error", "refused", "card"] as const satisfies readonly CommandReport["outcome"][];
/**
 * The code a command ended with: the commands spec's codes, the loop's own (a command still going, one a restart cut off, one already made, `UNCONFIRMED_ERROR`'s for one whose yes a restart lost),
 * `none` when it ended without one and `other` for a handler's own code.
 */
export const COMMAND_CODES = [...COMMAND_ERROR_CODES, "still_running", "interrupted", "already_made", "expired", "none", "other"] as const;
/** How long one command took: under 100 ms, 100 ms to 1 s, 1 to 5 s, 5 to 30 s, 30 s and more. */
export const COMMAND_DURATION_BUCKETS = ["<100ms", "100ms-1s", "1-5s", "5-30s", "30s+"] as const;

export type MessageSource = (typeof MESSAGE_SOURCES)[number];
export type TaskKind = (typeof TASK_KINDS)[number];
export type TaskOutcome = (typeof runOutcomes)[number];
export type AmountBucket = (typeof AMOUNT_BUCKETS)[number];
export type DurationBucket = (typeof DURATION_BUCKETS)[number];
export type Currency = (typeof CURRENCIES)[number];
export type ClientKind = (typeof CLIENT_KINDS)[number];
export type SpendBand = (typeof SPEND_BANDS)[number];
export type MessageBand = (typeof MESSAGE_BANDS)[number];
export type TaskBand = (typeof TASK_BANDS)[number];
export type CountedPlan = PlanId | "unknown";
export type StopReason = (typeof STOP_REASONS)[number];
export type TurnModel = (typeof TURN_MODELS)[number];
export type CommandOutcome = (typeof COMMAND_OUTCOMES)[number];
export type CommandCode = (typeof COMMAND_CODES)[number];

declare const randomId: unique symbol;
/** A month's pseudonym: 128 random bits as hex, made only by `MonthlyPseudonym` (`pseudonym.ts`), never from anything about the account. */
export type Pseudonym = string & { readonly [randomId]: true };

declare const catalogued: unique symbol;
/** A connector's name as the catalogue spells it: made only by `connectorOf`, so no other text is a field of an event. */
export type CatalogueProvider = string & { readonly [catalogued]: true };

declare const listed: unique symbol;
/** A command's name as the CLI catalogue spells it (`<namespace> <action>`, or a namespace alone): made only by `commandOf`, so no other text is a field of an event. */
export type CatalogueCommand = string & { readonly [listed]: true };

/** The closed set. A field is a literal union or a number: never a string a caller can fill. */
export type CountEvent =
  | { readonly name: "message_sent"; readonly from: MessageSource }
  | { readonly name: "task_started"; readonly kind: TaskKind }
  | { readonly name: "task_ended"; readonly outcome: TaskOutcome }
  | { readonly name: "spend_booked"; readonly category: SparksCategory; readonly cents: number }
  | { readonly name: "connector_used"; readonly provider: CatalogueProvider }
  | { readonly name: "payment_made_by_sylo"; readonly amount: AmountBucket; readonly currency: Currency }
  | { readonly name: "call_placed"; readonly under: (typeof CALL_PLACED_UNDER)[number] }
  | { readonly name: "session_ended"; readonly duration: DurationBucket }
  // A finished chat turn: its outcome, stop reason and model in words, its counts and times as numbers the boundary buckets, and its cost in cents to the hundredth.
  | {
      readonly name: "turn_ended";
      readonly outcome: RunOutcome;
      readonly stop: StopReason;
      readonly model: TurnModel;
      readonly steps: number;
      readonly commands: number;
      readonly failed: number;
      readonly durationMs: number;
      /** Undefined when the turn showed nothing first for the person's message (`FIRST_BUCKETS`' `none`). */
      readonly firstMs?: number | undefined;
      readonly cents: number;
    }
  // One command a turn, a task or a routine ran. `weight` is how many such commands the point stands for: one, or the number the budget held back (`CommandBudget`).
  | {
      readonly name: "command_ended";
      readonly command: CatalogueCommand;
      readonly outcome: CommandOutcome;
      readonly code: CommandCode;
      readonly durationMs: number;
      readonly weight?: number;
    }
  // One account's closed day as numbers alone: no id and no date (the point's own time says when). The boundary adds the month's pseudonym and the bands.
  | {
      readonly name: "account_day";
      readonly spendCents: number;
      readonly messages: number;
      readonly tasksStarted: number;
      readonly tasksEnded: number;
      readonly connectors: number;
    };

/** What an event is counted under besides its own fields, when the caller knows it. Never an identifier. */
export interface CountContext {
  readonly plan?: CountedPlan | undefined;
  readonly client?: ClientKind | undefined;
  /** For an `account_day` row alone: the account's pseudonym for this month. */
  readonly pseudonym?: Pseudonym | undefined;
}

/**
 * The data point's shape: one index (the event), text columns and numbers. Every event has five text columns (the plan, the client and three of its own) except
 * `turn_ended` (ten) and `command_ended` (six), whose own words go on past the fifth. `_sample_interval` makes a sum of `double1` a count.
 */
export interface CountPoint {
  readonly indexes: [string];
  readonly blobs: [string, string, string, string, string, ...string[]];
  readonly doubles: readonly number[];
}

/** The bucket whose upper edge the value is under, the last bucket for the rest; a value that is not a number is in the first. */
function bucketOf<T extends string>(value: number, edges: readonly number[], names: readonly T[]): T {
  const at = value >= 0 ? edges.findIndex((edge) => value < edge) : 0;
  return names[at < 0 ? names.length - 1 : at] as T;
}

export function amountBucket(amount: number): AmountBucket {
  return bucketOf(amount, [10, 50, 200, 1000], AMOUNT_BUCKETS);
}

export function durationBucket(ms: number): DurationBucket {
  return bucketOf(ms / 60_000, [1, 5, 15, 60], DURATION_BUCKETS);
}

/** The band of a day's spend, given in cents (a fraction of one is a fraction of a cent). */
export function spendBand(cents: number): SpendBand {
  return cents > 0 ? bucketOf(cents, [1, 10, 50, 200, 1000], SPEND_BANDS.slice(1)) : "0";
}

export function messageBand(count: number): MessageBand {
  return count > 0 ? bucketOf(count, [6, 21, 101], MESSAGE_BANDS.slice(1)) : "0";
}

export function taskBand(count: number): TaskBand {
  return count > 0 ? bucketOf(count, [3, 11], TASK_BANDS.slice(1)) : "0";
}

function stepBucket(steps: number): (typeof STEP_BUCKETS)[number] {
  return steps > 0 ? bucketOf(steps, [2, 4, 8, 16], STEP_BUCKETS.slice(1)) : "0";
}

function commandCountBucket(count: number): (typeof COMMAND_COUNT_BUCKETS)[number] {
  return count > 0 ? bucketOf(count, [2, 4, 8], COMMAND_COUNT_BUCKETS.slice(1)) : "0";
}

function turnDurationBucket(ms: number): (typeof TURN_DURATION_BUCKETS)[number] {
  return bucketOf(ms / 1000, [2, 5, 15, 60, 300], TURN_DURATION_BUCKETS);
}

function firstBucket(ms: number | undefined): (typeof FIRST_BUCKETS)[number] {
  return ms === undefined ? "none" : bucketOf(ms / 1000, [1, 3, 10], FIRST_BUCKETS.slice(1));
}

function commandDurationBucket(ms: number): (typeof COMMAND_DURATION_BUCKETS)[number] {
  return bucketOf(ms, [100, 1000, 5000, 30_000], COMMAND_DURATION_BUCKETS);
}

/** Pi's word for why a reply stopped, `none` when no reply came, `other` for any other word. */
export function stopOf(reason: string | undefined): StopReason {
  if (reason === undefined) {
    return "none";
  }
  return (STOP_REASONS as readonly string[]).includes(reason) && reason !== "none" ? (reason as StopReason) : "other";
}

/** The family of a Sylo model id (a deployment's `MODEL_ID`, never a person's words), or `other`: a model id itself is never a field. */
export function modelOf(id: string | undefined): TurnModel {
  if (id === undefined) {
    return "other";
  }
  if (/^deepseek\/deepseek-v4\.1-flash(?:-\d+)?$/u.test(id)) {
    return "deepseek-v4.1-flash";
  }
  return id === "openai/gpt-oss-120b" ? "gpt-oss-120b" : "other";
}

/** The code a command ended with when it is a listed one, `none` without one, `other` for a handler's own. */
export function codeOf(code: string | undefined): CommandCode {
  if (code === undefined) {
    return "none";
  }
  return (COMMAND_CODES as readonly string[]).includes(code) && code !== "none" && code !== "other" ? (code as CommandCode) : "other";
}

/**
 * Whether a name is a command the command line offers anywhere (`catalogueCommands`: every deployment, account and capability, and no person's own additions, so a Hub
 * app's namespace, named for the app, is not one), as `<namespace> <action>` or a namespace alone. Read per call from the namespaces' definitions (microseconds).
 */
function catalogues(name: string): boolean {
  const [namespace = "", action, ...rest] = name.split(" ");
  const actions = rest.length > 0 ? undefined : catalogueCommands().get(namespace);
  return actions !== undefined && (action === undefined || actions.has(action));
}

/** The catalogue's name for a command (`<namespace> <action>`, or a namespace whose action was not one of its own), or `other` for any it does not list. */
export function commandOf(name: string | undefined): CatalogueCommand {
  return (name !== undefined && catalogues(name) ? name : "other") as CatalogueCommand;
}

export function currencyOf(code: string | undefined): Currency {
  return (CURRENCIES as readonly string[]).includes(code ?? "") ? (code as Currency) : "other";
}

/** The catalogue's name for a connector, or `other` for any that it does not list. */
export function connectorOf(id: string): CatalogueProvider {
  return (connectorFor(id)?.id ?? "other") as CatalogueProvider;
}

export function clientOf(client: string | undefined): ClientKind {
  if (client === undefined) {
    return "unknown";
  }
  if (client.startsWith("sylo-app-store/")) {
    return "store";
  }
  if (client.startsWith("sylo-app/")) {
    return "app";
  }
  return client.startsWith("sylo-chat") ? "terminal" : "other";
}

const within = (set: readonly string[], value: unknown): value is string => typeof value === "string" && set.includes(value);

/**
 * The words each event's own text columns may hold, and nothing else: the first is the event's first field, then a payment's currency, a day's bands, or a turn's and a
 * command's further words. An event of three columns pads with empty ones. A command's name (like a connector's) is checked against the catalogue instead.
 */
const WORDS = {
  message_sent: [MESSAGE_SOURCES, [""], [""]],
  task_started: [TASK_KINDS, [""], [""]],
  task_ended: [runOutcomes, [""], [""]],
  spend_booked: [sparksCategories, [""], [""]],
  connector_used: [[], [""], [""]],
  payment_made_by_sylo: [AMOUNT_BUCKETS, CURRENCIES, [""]],
  call_placed: [CALL_PLACED_UNDER, [""], [""]],
  session_ended: [DURATION_BUCKETS, [""], [""]],
  account_day: [SPEND_BANDS, MESSAGE_BANDS, TASK_BANDS],
  turn_ended: [TURN_OUTCOMES, STOP_REASONS, TURN_MODELS, STEP_BUCKETS, COMMAND_COUNT_BUCKETS, COMMAND_COUNT_BUCKETS, TURN_DURATION_BUCKETS, FIRST_BUCKETS],
  command_ended: [[], COMMAND_OUTCOMES, COMMAND_CODES, COMMAND_DURATION_BUCKETS],
} as const satisfies Record<CountEvent["name"], readonly (readonly string[])[]>;

/** The columns an event says, read by name so a field that is not in the closed set is never looked at. */
function columnsOf(event: CountEvent): readonly unknown[] {
  switch (event.name) {
    case "message_sent":
      return [event.from, "", ""];
    case "task_started":
      return [event.kind, "", ""];
    case "task_ended":
      return [event.outcome, "", ""];
    case "spend_booked":
      return [event.category, "", ""];
    case "connector_used":
      return [event.provider, "", ""];
    case "payment_made_by_sylo":
      return [event.amount, event.currency, ""];
    case "call_placed":
      return [event.under, "", ""];
    case "session_ended":
      return [event.duration, "", ""];
    case "account_day":
      return [spendBand(event.spendCents), messageBand(event.messages), taskBand(event.tasksStarted)];
    case "turn_ended":
      return [
        event.outcome,
        event.stop,
        event.model,
        stepBucket(event.steps),
        commandCountBucket(event.commands),
        commandCountBucket(event.failed),
        turnDurationBucket(event.durationMs),
        firstBucket(event.firstMs),
      ];
    case "command_ended":
      return [event.command, event.outcome, event.code, commandDurationBucket(event.durationMs)];
    default:
      return [];
  }
}

/**
 * The data point of an event, or undefined for anything outside the closed set: a value that is not one of the words above, a name not listed, a number that is
 * not finite. Checked again here because a cast can get past the type.
 */
export function encode(event: CountEvent, context: CountContext = {}): CountPoint | undefined {
  const words: readonly (readonly string[])[] | undefined = WORDS[event.name];
  if (words === undefined) {
    return undefined;
  }
  const columns = columnsOf(event);
  const cents = centsIn(event);
  const weight = event.name === "command_ended" ? (event.weight ?? 1) : 1;
  if (
    !firstKnown(event, columns[0], words[0] ?? []) ||
    columns.length !== words.length ||
    !columns.every((column, at) => at === 0 || within(words[at] ?? [], column)) ||
    ![...figuresOf(event), cents].every((figure) => Number.isFinite(figure) && figure >= 0) ||
    !Number.isSafeInteger(weight) ||
    weight < 1
  ) {
    return undefined;
  }
  // A closed day's bands point is written in the same call as its pseudonym row and shares its timestamp, so it never carries the plan (or the client): a plan beside
  // a pseudonym would say which pseudonyms pay.
  const plan = event.name !== "account_day" && within(PLAN_IDS, context.plan) ? context.plan : "unknown";
  const client = event.name !== "account_day" && within(CLIENT_KINDS, context.client) ? context.client : "unknown";
  const [first = "", second = "", third = "", ...more] = columns as readonly string[];
  return { indexes: [event.name], blobs: [plan, client, first, second, third, ...more], doubles: [weight, cents] };
}

/** Whether an event's first column is one of its words: a connector's and a command's against their catalogues, every other against its list. */
function firstKnown(event: CountEvent, value: unknown, words: readonly string[]): boolean {
  switch (event.name) {
    case "connector_used":
      return value === "other" || (typeof value === "string" && connectorFor(value) !== undefined);
    case "command_ended":
      return value === "other" || (typeof value === "string" && catalogues(value));
    default:
      return within(words, value);
  }
}

/** Every number an event carries that the boundary buckets, checked before it is: one that is not finite, or is negative, has no bucket of its own. */
function figuresOf(event: CountEvent): readonly number[] {
  switch (event.name) {
    case "account_day":
      return [event.spendCents, event.messages, event.tasksStarted, event.tasksEnded, event.connectors];
    case "turn_ended":
      return [event.steps, event.commands, event.failed, event.durationMs, event.firstMs ?? 0];
    case "command_ended":
      return [event.durationMs];
    default:
      return [];
  }
}

/** The cents an event's point carries in `double2`: a spend booking's and a turn's cost, none for any other. */
function centsIn(event: CountEvent): number {
  return event.name === "spend_booked" || event.name === "turn_ended" ? event.cents : 0;
}

/** The marker in `blob1` of an account's row of a day (its index is the pseudonym), which no plan word is, so the pull tells the two shapes apart. */
export const DAY_ROW = "account_day_row";
const PSEUDONYM_FORM = /^[0-9a-f]{32}$/;

/**
 * The row an `account_day` event is for one pseudonym: its index is the month's pseudonym and its numbers are the day's days (one), messages, tasks started and ended,
 * the spend to the cent and the distinct connectors. Nothing else rides with it: no plan, client, platform or date. Undefined for any other event or a missing pseudonym.
 */
export function encodeDayRow(event: CountEvent, context: CountContext = {}): CountPoint | undefined {
  if (event.name !== "account_day" || typeof context.pseudonym !== "string" || !PSEUDONYM_FORM.test(context.pseudonym) || encode(event) === undefined) {
    return undefined;
  }
  const doubles = [1, event.messages, event.tasksStarted, event.tasksEnded, Math.round(event.spendCents), event.connectors].map((figure) => Math.round(figure));
  return { indexes: [context.pseudonym], blobs: [DAY_ROW, "", "", "", ""], doubles };
}

/** A spend booking, as the event says it: cents to the hundredth, since one model call costs a fraction of a cent and a sum of whole cents would read zero. */
export function spendEvent(usd: number, category: SparksCategory): CountEvent {
  return { name: "spend_booked", category, cents: centsOf(usd) };
}

/** Dollars as cents to the hundredth, as a spend booking and a turn's cost say them. */
export function centsOf(usd: number): number {
  return Math.round(usd * 10_000) / 100;
}
