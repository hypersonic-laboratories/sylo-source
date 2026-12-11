// The account's day of paid work, in one ledger: every model call, search and picture the Feed pays for books its cost here, whichever feature
// made it, and every call asks here first. A person's per-feature caps (the Feed's, an import's) shape each feature and stay; this
// is the ceiling over all of them, which also covers what has no day count of its own (chat turns, tasks, browser tasks, routines' runs,
// the memory's sweep and upkeep).
//
// Every booking also says where the work came from: the person (no source), or a Hub tool app (its id), whether the app's own AI call or a task its call
// started. The same `record` that fills the category, the day and the week books the app's own line (`hub-apps/spend.ts`), so the Sparks ceiling and the
// Sparks an app shows are one booking and cannot drift apart: there is no second path to forget.
//
// The same bookings also fill the person's week of Sparks (`sparks.ts`), the allowance a plan gives: a call is refused when the day's ceiling or the
// week's Sparks are used up, and the week renews on the person's own 7-day window.
//
// `record` is also where a booking's owner is decided: the guard's task (`RunGuard.runId`) or, through a shared guard, the task in scope (`inRun`).
// The same call writes the week, the category and that task's row (`spend.runs`), so a task's cost is one number that the usage page's rows and the task's record both come from
// (`docs/architecture/sparks-usage.md`, "What a task cost").
//
// Every booking names what it was for, one of a small fixed set (`sparksCategories`: chat, tasks, browser, images, video, calls, Mepedia, imports, the Feed,
// connected apps, other). `record` takes the category as a required argument, so a spender that does not name one does not compile, and the model, search
// and picture layers are handed a guard already tagged (`as`). The week's dollars are kept by category beside the total, so the person can see what their
// Sparks went on (client protocol rules 931 to 934), and each UTC day's dollars and calls are kept by category for the last two weeks, so the team sees
// what the work costs (`spend.category`, one content-free line per category and day).
//
// Kept in this object's storage as numbers alone (the UTC day, the dollars and the calls; the week's start and dollars). The
// day's totals reach the log and, at the configured value, the error tracker as counts: never a message, a query or a name.
//
// At a home the account's ledger is its relay's, which tells the runtime the week and the day after each booking (`take`): the meter, the rows and the check before
// a paid call read those, and this object's own bookings then count only the day's calls and which Hub app the week's work came from.
import { AsyncLocalStorage } from "node:async_hooks";
import { type Ceiling, canSpend, dayKey, emptyLedger, type Ledger, readLedger, rolled, spend } from "@sylo/loop/extract";
import { type SparksCategory, type SparksRow, sparksCategories, sparksRows } from "@sylo/protocol/client/frames";
import { AppSpendLog, isAppId, MOST_APPS } from "./hub-apps/spend.ts";
import type { Log } from "./log.ts";
import { IN_FLIGHT_CALL_USD, type PersonCategory, type PersonGuard, type RunGuard, type SafetyGuard, type SpendGuard } from "./model/spend.ts";
import { PLAN_IDS, type PlanId, SPARKS_PER_USD, sparksOf, WEEK_MS, weekOf } from "./sparks.ts";

/** The day's running ledger: `{ day, usd, calls }`. */
const LEDGER_KEY = "account.day";
/** What the day has already said, so each line is made once a day: `{ day, steps, alerted, limited }`. */
const SAID_KEY = "account.said";
/** The person's current window of Sparks: `{ start, usd }`, the window's first instant and the dollars booked in it. */
const WEEK_KEY = "sparks.week";
/** When the person's week renews, if a Hub app booked in it: the moment the devices must be told the apps' figures again (`retellDue`). A number alone. */
const RETELL_KEY = "hubapp.retell";
/** The window whose end of Sparks has already been said in the log, so the line is made once a window: its start. */
const WEEK_SAID_KEY = "sparks.said";
/** The window whose nearing end has already been told the person (`AccountSpendHost.weekLow`), so it is told once a window: its start. */
const WEEK_LOW_KEY = "sparks.low";
/** The share of the week's Sparks used from which the person is told, once a window, what is left and when it refills. It holds and refuses nothing. */
export const WEEK_LOW_AT = 0.8;
/** The last days' dollars and calls by category: `{ days: { [day]: { [category]: [usd, calls] } }, said }`, `said` the latest day whose lines were made. */
const CATEGORY_KEY = "sparks.categories";
/** The Sparks balance past the week, which storage kept past the plan is booked from, and the credits it has taken: `{ sparks, refs }`. */
const BALANCE_KEY = "sparks.balance";
/** At a home, the account's ledger as its relay last told it (`ToldLedger`): numbers alone. */
const TOLD_KEY = "sparks.told";
/** What was booked for each task, in dollars: `[runId, usd][]`, the task booked last at the end (`AccountSpend.record` is the only writer). */
const RUNS_KEY = "spend.runs";
/** The UTC day whose check cap (`SAFETY_CHECKS_PER_DAY`) has already been said in the log, so the line is made once a day: the day's key alone. */
const SAFETY_SAID_KEY = "safety.said";
/** The tally the rows replaced: read once into `RUNS_KEY` and dropped. */
const OLD_TALLY_KEY = "run.tally";
/** The tasks whose row is kept, newest by last booking: far more than ever run at once, so a task still going is never the one that goes. */
export const RUN_ROWS = 256;
/** How many UTC days of spend by category are kept. */
export const CATEGORY_DAYS_KEPT = 14;

/**
 * The most checks of other people's items an account pays for in a UTC day (`AccountSpend.safetyGuard`), under the day's ceiling. Other people decide how many items
 * arrive, so this cap holds in every loop mode: it bounds what strangers can make the account spend, and a check past it is not made (the item is not folded and is never
 * added on its own). Far above a busy person's day: 300 items a day per receiver is the route's own limit.
 *
 * Every check is a call against the account's day, and Free's day is 2,500 calls (`ACCOUNT_SPEND.free` in `@sylo/loop`), so this cap alone would let strangers take 80%
 * of a Free person's day. What keeps it near 12% is the route's limit in front of the judge: whoever wires the call (the peer route, PR 13) keeps that limit, and if it
 * is raised or more inbound items arrive (groups), lowers this cap with it.
 */
export const SAFETY_CHECKS_PER_DAY = 2_000;

/** The dollars between two `spend.day` lines in the log, so a busy day makes a handful of lines and a quiet one none. */
export const LOG_STEP_USD = 0.25;

/**
 * The guards of one piece of work: a task's, built once from the run's own source (`run-work.ts`), a turn's or a routine's, which has no app. A paid layer is given
 * this with its work, never a guard of its own made apart from it, so what it books is the work's app's too (`AccountSpend.as`).
 */
export type Booker = (category: SparksCategory) => RunGuard;

/** The person's own work's guards, a category at a time (`AccountSpend.own`): not a `Booker`, so what takes a run's, as the connected apps and the box's holders do, refuses it. */
export type PersonBooker = (category: PersonCategory) => PersonGuard;

/** Which day's ceiling a plan is on (`accountCeiling`): Free's, or every other plan's. */
export function personPlan(plan: PlanId): "free" | "paid" {
  return plan === "free" ? "free" : "paid";
}

/** The bindings the account's day reads. */
export interface AccountSpendEnv {
  /** One account's spend in a UTC day, in USD, at which the error tracker hears of it once; unset, `ALERT_FRACTION` of the day's ceiling. */
  readonly SPEND_ALERT_ACCOUNT_USD?: string;
}

/** The share of the day's ceiling at which an account is alerted when no value is configured. */
/** The desks whose work is the person's own and no task's, and which booked under `tasks` before the lab kept a row for each task. */
export type Desk = "ideas" | "brief" | "journal" | "routine" | "probe" | "same-act";

/**
 * The category a desk books under (the one table): `tasks` is a task's work alone and a desk is never given it. The Ideas
 * share the feed's daily money; the Brief's lines and the Journal are made from the notes, booked under `mepedia`; a routine's turn and its search are chat work; the check
 * of a model sends no call. The same-act judge books as chat, which a booking under a task (`inRun`) makes the task's (`record`).
 */
export function deskCategory(desk: Desk, _lab?: boolean): SparksCategory {
  switch (desk) {
    case "ideas":
      return "feed";
    case "brief":
    case "journal":
      return "mepedia";
    case "routine":
    case "same-act":
      return "chat";
    case "probe":
      return "other";
  }
}

export const ALERT_FRACTION = 0.7;

export type SpendAlertKind = "account_alert" | "account_limit";

/** What the error tracker hears of an account's day: its class name and its `code` (the kind) tag, nothing else. */
export class SpendAlert extends Error {
  readonly code: SpendAlertKind;

  constructor(kind: SpendAlertKind) {
    super(kind);
    this.name = "SpendAlert";
    this.code = kind;
  }
}

export interface AccountSpendHost {
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly now: () => number;
  /** The account's ceiling for the day, from its plan. */
  readonly ceiling: () => Ceiling;
  /**
   * The plan the person is on and the Sparks it gives a week. `known: false` is a plan nobody has read (the caller took Free): a relay tells its runtime no plan
   * then, rather than Free.
   */
  readonly plan: () => { readonly id: PlanId; readonly sparksPerWeek: number; readonly known?: boolean };
  /**
   * Whether the plan is the relay's to say (the home spec, rule 28): at a home the plan, the week's limit and the day's ceiling are what the told ledger carries, and
   * `plan` and `ceiling` are never read for a decision. Until the relay has told them nothing is refused here: the relay's gateway holds the week and the day.
   */
  readonly relayPlan?: boolean;
  readonly log: Log;
  /** Tells the error tracker, content-free: the kind alone. Called once a day for each kind. */
  readonly alert: (kind: SpendAlertKind) => void;
  readonly alertUsd?: number | undefined;
  /** Told after a booking that came from a Hub tool app (its id), so the devices that show what it cost are told again; called for every such booking, so it coalesces. */
  readonly booked?: (app: string) => void;
  /** Told after each paid booking, for the anonymous counts: the dollars and the category, nothing of what the work was. */
  readonly counted?: (usd: number, category: SparksCategory) => void;
  /** Asks for a wake at `at` (ms since the epoch), the end of the week a Hub app booked in, so `retellDue` can be read then even if the object was evicted meanwhile. */
  readonly wakeAt?: (at: number) => void;
  /** Told after every booking, so a relay tells its runtime the ledger again (the home spec, rule 28); called for each, so it coalesces. */
  readonly changed?: () => void;
  /** Told after the balance moved (a credit, or storage booked from it), so what the balance carries is told to the backend again. */
  readonly balanceChanged?: () => void;
  /** Passed by the object and no longer read: left optional until the sweep deletes it. */
  readonly keepsRecord?: () => boolean;
  /**
   * Told, as the booking is made, that the task `runId`'s row moved: the runs reprice the record of an ended task from it (`Runs.costMoved`). Called for each booking owned by a task, never
   * awaited and never failing it.
   */
  readonly costMoved?: (runId: string) => void;
  /**
   * Told once a window, as the booking that takes the week past `WEEK_LOW_AT` of its Sparks is made (and not past all of them): the week as it then stands, for one line
   * to the person of what is left and when it refills. Never awaited and never failing the booking.
   */
  readonly weekLow?: (week: SparksWeek) => void;
}

/**
 * The account's week and day as a relay's ledger holds them, which it tells its home's runtime (the home spec, rule 28): in Sparks, never dollars, and nothing but
 * numbers and the day's key. `by` holds each category that used some, adding up to `used`.
 */
export interface ToldLedger {
  readonly start: number;
  readonly used: number;
  readonly by: Readonly<Partial<Record<SparksCategory, number>>>;
  readonly day: string;
  readonly daySparks: number;
  readonly calls: number;
  /** The plan the relay has the account on with that plan's limits, all four or none: the Sparks a week, the day's ceiling in Sparks and in calls. */
  readonly plan?: PlanId;
  readonly weekLimit?: number;
  readonly dayLimit?: number;
  readonly dayCalls?: number;
}

/** The rows as kept, well formed ones only: a run's id and a finite, non-negative number of dollars; the newest `RUN_ROWS`. */
function readRunRows(value: unknown): [string, number][] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rows: [string, number][] = [];
  for (const row of value.slice(-RUN_ROWS) as unknown[]) {
    if (Array.isArray(row) && typeof row[0] === "string" && row[0] !== "" && typeof row[1] === "number" && Number.isFinite(row[1]) && row[1] >= 0) {
      rows.push([row[0], row[1]]);
    }
  }
  return rows;
}

const wholeSparks = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** A stored told ledger, or undefined for anything of another shape: a bad value can only make a home read its own ledger again. */
function readTold(held: unknown): ToldLedger | undefined {
  if (typeof held !== "object" || held === null) {
    return undefined;
  }
  const told = held as Partial<Record<keyof ToldLedger, unknown>>;
  const { start, used, day, daySparks, calls } = told;
  if (
    !Number.isSafeInteger(start) ||
    !wholeSparks(used) ||
    typeof day !== "string" ||
    !DAY_FORMAT.test(day) ||
    !wholeSparks(daySparks) ||
    !wholeSparks(calls)
  ) {
    return undefined;
  }
  const by: Partial<Record<SparksCategory, number>> = {};
  const stored = typeof told.by === "object" && told.by !== null ? (told.by as Record<string, unknown>) : {};
  for (const category of sparksCategories) {
    const sparks = stored[category];
    if (wholeSparks(sparks) && sparks > 0) {
      by[category] = sparks;
    }
  }
  const { plan, weekLimit, dayLimit, dayCalls } = told;
  const limits =
    PLAN_IDS.includes(plan as PlanId) && Number.isSafeInteger(weekLimit) && (weekLimit as number) > 0 && wholeSparks(dayLimit) && wholeSparks(dayCalls)
      ? { plan: plan as PlanId, weekLimit: weekLimit as number, dayLimit, dayCalls }
      : {};
  return { start: start as number, used, by, day, daySparks, calls, ...limits };
}

/** Why a call is refused: the person's Sparks for the week are used up, or the account's day of paid work is. */
export type SpendLimit = "week" | "day";

/**
 * A deep import's own allowance, kept by whoever runs the import in its own storage (the history cursor): numbers and the source's id alone. `capUsd` and `capCalls` are the
 * most the import may spend in all; `usd` and `calls` what it has. The account never keeps it, so it cannot outlive the import it belongs to.
 */
export interface ImportLedger {
  readonly source: string;
  readonly capUsd: number;
  readonly capCalls: number;
  readonly usd: number;
  readonly calls: number;
}

/** How the import's ledger is read and added to: the caller's own storage (`ImportLedger` is its record), so a restart loses nothing and the account holds none of it. */
export interface ImportAccess {
  /** The import's ledger now, or undefined once it has none (no import is running): then nothing passes. */
  readonly ledger: () => ImportLedger | undefined;
  /** Adds a booking to the import's ledger; the account's own booking is made first. The numbers are already cleaned (finite, not negative, whole calls). */
  readonly book: (usd: number, calls: number) => void;
}

/** What stops another call of an import: the week's Sparks (`week`), the account's day even with the import's allowance added (`day`), or the allowance spent (`allowance`). */
export type ImportLimit = SpendLimit | "allowance";

/** The guard of a deep import's calls (category `imports`): a `PersonGuard` that also says why it refused. */
export interface ImportGuard extends PersonGuard {
  /** What stops another call now, if anything. The week is looked at first, since it comes back the latest, then the allowance, then the day. */
  limit(): ImportLimit | undefined;
}

/** The person's week of Sparks as it stands: for the Plan and Sparks screen. */
export interface SparksWeek {
  readonly plan: PlanId;
  /** Sparks used in this window; may pass `limit` by what the last call cost. */
  readonly used: number;
  /** Sparks the plan gives a window. */
  readonly limit: number;
  /** When the window ends and the Sparks renew, in ms since the epoch. */
  readonly renews: number;
}

interface Week {
  readonly start: number;
  readonly usd: number;
  /** The window's dollars by category, for the person's own work. Absent on a window begun before categories were kept; what it holds short of `usd` is told as `other`. */
  readonly by?: Dollars;
  /** The window's dollars by Hub app: the work each app's calls started, whatever its kind. A booking is in `by` or here, never both, so the two and `usd` agree. */
  readonly apps?: AppDollars;
  /**
   * The same apps' dollars by the category each booking named: at a home, what is taken out of the relay's categories, which hold every app's work under its kind, to
   * show as the apps'.
   */
  readonly appsBy?: Dollars;
}

/** One row of the week's Sparks: a category's, or `apps`, the Hub apps' together. */
export interface SparksCategoryUse {
  readonly category: SparksRow;
  readonly sparks: number;
}

/** One Hub app's Sparks in the week. */
export interface SparksAppUse {
  readonly app: string;
  readonly sparks: number;
}

/** The week's Sparks as the person is shown them: the rows (the `apps` row among them) and the apps it is made of, all adding up to the week's Sparks used. */
export interface SparksSplit {
  readonly rows: readonly SparksCategoryUse[];
  readonly apps: readonly SparksAppUse[];
}

/**
 * What the day's ledger is kept by: the week's categories, `storage`, which is booked from the balance and is in no week (`bookStorage`), and `safety`, the checks of
 * items other people sent, which are in the day and in no week (`safetyGuard`). Neither of the two is a category of the client protocol: the person's week never shows
 * them, and the team reads them in the `spend.category` lines.
 */
export type LedgerCategory = SparksCategory | "storage" | "safety";
export const LEDGER_CATEGORIES: readonly LedgerCategory[] = Object.freeze([...sparksCategories, "storage", "safety"]);

type DayCategories = Partial<Record<LedgerCategory, readonly [usd: number, calls: number]>>;

interface CategoryDays {
  readonly days: Readonly<Record<string, DayCategories>>;
  readonly said: string;
}

interface Balance {
  readonly sparks: number;
  readonly refs: readonly string[];
}

/** The most Sparks one credit adds: 400 dollars. */
export const MAX_CREDIT = 100_000_000_000;
/** How many credit refs are kept to tell a retried credit from a new one. */
const CREDIT_REFS_KEPT = 256;
const CREDIT_REF = /^[\x20-\x7e]{1,128}$/u;

const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/u;

/** One stored day's categories: each a pair of finite non-negative numbers, anything else dropped. */
function readDay(held: unknown): DayCategories {
  const kept: Partial<Record<LedgerCategory, readonly [number, number]>> = {};
  for (const category of LEDGER_CATEGORIES) {
    const pair: unknown = typeof held === "object" && held !== null ? (held as Record<string, unknown>)[category] : undefined;
    if (Array.isArray(pair) && pair.length === 2 && pair.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) {
      kept[category] = [pair[0] as number, pair[1] as number];
    }
  }
  return kept;
}

/** The days a stored value holds, read as above; a bad value can only lose a count. */
function readCategoryDays(held: unknown): CategoryDays {
  const record = typeof held === "object" && held !== null ? (held as { days?: unknown; said?: unknown }) : {};
  const stored = typeof record.days === "object" && record.days !== null ? Object.entries(record.days) : [];
  return {
    days: Object.fromEntries(
      stored.filter(([day, each]) => DAY_FORMAT.test(day) && typeof each === "object" && each !== null).map(([day, each]) => [day, readDay(each)]),
    ),
    said: typeof record.said === "string" ? record.said : "",
  };
}

const round9 = (n: number): number => Math.round(n * 1e9) / 1e9;

/** A window's stored dollars by category: the fixed categories alone, each a finite non-negative number. */
function readBy(held: unknown): Readonly<Partial<Record<SparksCategory, number>>> {
  const by: Partial<Record<SparksCategory, number>> = {};
  if (typeof held === "object" && held !== null) {
    for (const category of sparksCategories) {
      const usd: unknown = (held as Record<string, unknown>)[category];
      if (typeof usd === "number" && Number.isFinite(usd) && usd > 0) {
        by[category] = usd;
      }
    }
  }
  return by;
}

type Dollars = Readonly<Partial<Record<SparksCategory, number>>>;
/** A window's dollars by Hub app id. */
type AppDollars = Readonly<Record<string, number>>;

/** A window's stored dollars by app: valid ids alone (at most `MOST_APPS`), each a finite positive number. */
function readApps(held: unknown): AppDollars {
  const apps: Record<string, number> = {};
  if (typeof held === "object" && held !== null) {
    for (const [app, usd] of Object.entries(held).slice(0, MOST_APPS)) {
      if (isAppId(app) && typeof usd === "number" && Number.isFinite(usd) && usd > 0) {
        apps[app] = usd;
      }
    }
  }
  return apps;
}

/**
 * The window's dollars by category and by app, with what the window holds beyond them (booked before categories were kept, or rounding dust) told as `other`.
 * What they hold more than the window (a half-nanodollar tie rounded the other way, or a damaged stored value) is scaled down to it, categories and apps together.
 */
function completed(by: Dollars, apps: AppDollars, usd: number): { readonly by: Dollars; readonly apps: AppDollars } {
  const held = sparksCategories.reduce((sum, category) => sum + (by[category] ?? 0), 0) + Object.values(apps).reduce((sum, each) => sum + each, 0);
  if (held > usd && held > 0) {
    const scale = Math.max(0, usd) / held;
    const scaled: Partial<Record<SparksCategory, number>> = {};
    for (const category of sparksCategories) {
      const share = round9((by[category] ?? 0) * scale);
      if (share > 0) {
        scaled[category] = share;
      }
    }
    const scaledApps: Record<string, number> = {};
    for (const [app, each] of Object.entries(apps)) {
      const share = round9(each * scale);
      if (share > 0) {
        scaledApps[app] = share;
      }
    }
    return { by: scaled, apps: scaledApps };
  }
  return { by: usd - held > 1e-9 ? { ...by, other: round9((by.other ?? 0) + (usd - held)) } : by, apps };
}

export interface Share {
  readonly category: SparksRow;
  /** The Hub app of a share in the `apps` row; one share for each app, none for the row itself. */
  readonly app?: string;
  sparks: number;
  readonly fraction: number;
}

/** The order ties are settled in: the fixed row order, then an app's id. */
const rankOf = (a: Share, b: Share): number => {
  const byRow = sparksRows.indexOf(a.category) - sparksRows.indexOf(b.category);
  if (byRow !== 0) {
    return byRow;
  }
  return (a.app ?? "").localeCompare(b.app ?? "", "en");
};

const sharesOfDollars = (usd: number): { readonly sparks: number; readonly fraction: number } | undefined => {
  const exact = Number((Math.max(0, usd) * SPARKS_PER_USD).toFixed(6));
  return exact > 0 ? { sparks: Math.floor(exact), fraction: exact - Math.floor(exact) } : undefined;
};

/** Each category's and each app's dollars as Sparks, rounded down, with the fraction that was lost; one with no dollars has no share. */
function sharesOf(by: Dollars, apps: AppDollars): Share[] {
  const kinds = sparksCategories.flatMap((category) => {
    const share = sharesOfDollars(by[category] ?? 0);
    return share === undefined ? [] : [{ category, ...share }];
  });
  const each = Object.entries(apps).flatMap(([app, usd]) => {
    const share = sharesOfDollars(usd);
    return share === undefined ? [] : [{ category: "apps" as const, app, ...share }];
  });
  return [...kinds, ...each];
}

/**
 * The week's dollars by category as whole Sparks that add up to `sparksOf(usd)` exactly: each category's share rounded down, then the Sparks left over
 * (what rounding the total up gave, and the fractions) given one each to the largest fractions. Should the shares already exceed the total (rounding
 * that drifted the other way, or a damaged stored value), the excess is taken back one Spark at a time from the smallest fractions that still hold one.
 * Largest first; a category with none is left out.
 */
export function sparksByCategory(by: Dollars, usd: number): readonly SparksCategoryUse[] {
  return sparksSplit(by, {}, usd).rows;
}

/**
 * The week as the person is shown it, in one pass so every number agrees by construction: each category's and each Hub app's dollars as whole Sparks, fitted
 * together to the week's Sparks used (`sparksByCategory` says how), then the apps' Sparks added up as the `apps` row. The rows add up to `used`, the apps add up to
 * the `apps` row, and an app's Sparks here are the Sparks of its own Hub page, which is read from this too. Largest first; one that used none is left out. `total` is
 * the Sparks the rows add up to: the week's own, or at a home the relay's, which its dollars here only stand for.
 */
export function sparksSplit(by: Dollars, apps: AppDollars, usd: number, total = sparksOf(usd)): SparksSplit {
  const held = completed(by, apps, usd);
  const shares = sharesOf(held.by, held.apps);
  // Nothing to share out yet something used (a week of one nanodollar, categories scaled to nothing, a damaged value): it is told as `other`.
  if (shares.length === 0 && total > 0) {
    shares.push({ category: "other", sparks: 0, fraction: 0 });
  }
  fitToTotal(shares, total);
  const used = shares.filter((share) => share.sparks > 0).sort((a, b) => b.sparks - a.sparks || rankOf(a, b));
  const each: SparksAppUse[] = used.flatMap((share) => (share.app === undefined ? [] : [{ app: share.app, sparks: share.sparks }]));
  const appsTotal = each.reduce((sum, row) => sum + row.sparks, 0);
  const rows: SparksCategoryUse[] = [
    ...used.flatMap((share) => (share.app === undefined ? [{ category: share.category, sparks: share.sparks }] : [])),
    ...(appsTotal > 0 ? [{ category: "apps" as const, sparks: appsTotal }] : []),
  ];
  rows.sort((a, b) => b.sparks - a.sparks || sparksRows.indexOf(a.category) - sparksRows.indexOf(b.category));
  return { rows, apps: each };
}

/** Changes the shares' Sparks, one at a time, until they add up to `total`: Sparks to the largest fractions, or taken back from the smallest. */
export function fitToTotal(shares: Share[], total: number): void {
  let rest = total - shares.reduce((sum, share) => sum + share.sparks, 0);
  const byFraction = [...shares].sort((a, b) => b.fraction - a.fraction);
  for (let at = 0; rest > 0 && byFraction.length > 0; at = (at + 1) % byFraction.length, rest -= 1) {
    const share = byFraction[at];
    if (share !== undefined) {
      share.sparks += 1;
    }
  }
  // Excess: smallest fraction first (ties by the fixed category order), only from a share that still has a Spark; ends when it is all taken back.
  const smallest = [...shares].sort((a, b) => a.fraction - b.fraction || rankOf(a, b));
  while (rest < 0) {
    const holding = smallest.filter((share) => share.sparks > 0);
    if (holding.length === 0) {
      return;
    }
    for (const share of holding) {
      if (rest >= 0) {
        break;
      }
      share.sparks -= 1;
      rest += 1;
    }
  }
}

interface Said {
  readonly day: string;
  readonly steps: number;
  readonly alerted: boolean;
  readonly limited: boolean;
}

/** The configured alert value, or undefined when none is set or it isn't a positive number. */
export function alertUsdOf(env: AccountSpendEnv): number | undefined {
  const value = Number(env.SPEND_ALERT_ACCOUNT_USD);
  return env.SPEND_ALERT_ACCOUNT_USD === undefined || !Number.isFinite(value) || value <= 0 ? undefined : value;
}

export class AccountSpend {
  readonly #host: AccountSpendHost;
  readonly #guards = new Map<string, SpendGuard>();
  /** The same bookings seen by the Hub app they came from. */
  readonly #apps: AppSpendLog;
  /** The paid model calls begun and not yet booked, held at `IN_FLIGHT_CALL_USD` each against the week and the day. A restart ends them all, so none is stored. */
  #inFlight = 0;
  /** The checks of other people's items begun and not yet booked (`safetyGuard`): held the same way against the day and the check's cap, never against the week. */
  #safetyInFlight = 0;
  /** The one guard of those checks, made at its first use. */
  #safety: SafetyGuard | undefined;
  /** The task a call is being made for, where the call's own layer does not know it (`inRun`): the owner of a booking made under it (`#owner`). */
  readonly #scope = new AsyncLocalStorage<string>();
  /** The guards of one task, by category, Hub app and task: the newest `RUN_ROWS`, so the map cannot grow. A guard keeps its identity while it is here. */
  readonly #runGuards = new Map<string, RunGuard>();
  /** Where a task's guard came from, for a layer that keeps one thing for each ledger guard (a Composio client): the guard the task's is made from, and the task. */
  readonly #origins = new WeakMap<SpendGuard, { readonly base: RunGuard; readonly runId: string }>();
  /** What was booked for each task (`RUNS_KEY`), in dollars; undefined until read. */
  #rows: Map<string, number> | undefined;

  constructor(host: AccountSpendHost) {
    this.#host = host;
    this.#apps = new AppSpendLog(host.storage.kv, host.now, host.log);
  }

  /**
   * The Sparks the work of the Hub app `app` cost (its AI calls and the tasks its calls started) in the person's Sparks week, and today. The week is the app's line of
   * `split` itself, so its Hub page, the Settings row and the week's total are one number; today is the UTC day's dollars at the same rate, never more than the week
   * (a week begun in the middle of the day does not hold the morning before it).
   */
  appSparks(app: string): { readonly today: number; readonly week: number } {
    const week = this.split().apps.find((each) => each.app === app)?.sparks ?? 0;
    return { today: Math.min(this.#apps.today(app), week), week };
  }

  /** Whether another paid call fits: the person has Sparks left this week, and the day's dollars and calls are both under the ceiling. */
  allows(): boolean {
    return this.limit() === undefined;
  }

  /**
   * Begins a paid model call: undefined when it does not fit with the calls already begun and not yet booked counted as spent (`limit`), else its end, which gives the
   * place back once the call is booked (or ends without a booking). Checked and taken in one step, so a day or week with room for one call lets one of them through.
   */
  begin(): (() => void) | undefined {
    if (this.stops() !== undefined) {
      return undefined;
    }
    this.#inFlight += 1;
    let open = true;
    return () => {
      if (open) {
        open = false;
        this.#inFlight -= 1;
      }
    };
  }

  /**
   * What `begin` refuses a paid call for now, the calls begun and not yet booked counted as spent: the week's Sparks or the account's day; undefined when one fits.
   * A refused call names it (`ModelCallError.limit`), so a run that ends on it says that limit even when the account, read again without the calls in flight, has room.
   */
  stops(): SpendLimit | undefined {
    const held = { usd: this.#inFlight * IN_FLIGHT_CALL_USD, calls: this.#inFlight };
    // The checks in flight are the day's too, never the week's.
    const day = { usd: held.usd + this.#safetyInFlight * IN_FLIGHT_CALL_USD, calls: held.calls + this.#safetyInFlight };
    return this.#limitOf(held, day);
  }

  /**
   * Whether another call on the person's own model fits: it costs no Sparks and no dollars of ours, so only the day's count of calls is held to the
   * ceiling, the cap that stops a runaway loop spending the person's own money without end.
   */
  allowsOwn(): boolean {
    const now = this.#host.now();
    return canSpend(this.#ledger(now), { usd: Number.POSITIVE_INFINITY, calls: this.#ceiling().calls }, now);
  }

  /**
   * What stops another paid call, if anything: the week's Sparks first, since they come back the latest. `held` is the dollars and calls of paid work
   * that has begun but is not booked yet (a clip takes a minute): counted as already spent, so work begun together cannot all pass the same room.
   */
  limit(held?: { readonly usd: number; readonly calls: number }): SpendLimit | undefined {
    return this.#limitOf(held, held);
  }

  /** `limit`, with what is held against the week and against the day apart: a check of another person's item in flight is the day's alone. */
  #limitOf(
    weekHeld: { readonly usd: number; readonly calls: number } | undefined,
    held: { readonly usd: number; readonly calls: number } | undefined,
  ): SpendLimit | undefined {
    if (!this.#holds()) {
      return undefined;
    }
    const now = this.#host.now();
    const week = this.sparks();
    if (week.used + sparksOf(weekHeld?.usd ?? 0) >= week.limit) {
      if (week.used >= week.limit) {
        this.#weekLimited(week);
      }
      return "week";
    }
    return this.#dayLimit(now, held);
  }

  /** Whether the account's day stops another paid call, `held` counted as spent; the week is not looked at. */
  #dayLimit(now: number, held: { readonly usd: number; readonly calls: number } | undefined): "day" | undefined {
    if (!this.#holds()) {
      return undefined;
    }
    const today = this.#paidDay(now);
    const counted = held === undefined ? today : { ...today, usd: today.usd + held.usd, calls: today.calls + held.calls };
    if (!canSpend(counted, this.#ceiling(), now)) {
      // Only a day that is spent by itself is told (once a day); one that calls in flight hold is refused quietly, since it may have room again in a moment.
      if (held === undefined || !canSpend(today, this.#ceiling(), now)) {
        this.#limited(now);
      }
      return "day";
    }
    return undefined;
  }

  /**
   * The guard of the check of an item another person sent, before its card is drawn (`model/safety-judge.ts`; multiplayer design, "The filter"). It allows a check while
   * the account's day has room under its ceiling and the day has made fewer than `SAFETY_CHECKS_PER_DAY` checks, counting those in flight; the week's Sparks are never asked,
   * so a person whose week is used up is still protected. A booking goes to the day (its dollars and calls, so the ceiling holds over it) and to the day's `safety` row, and
   * never to the week, a Hub app's line or a task's row: messages between people cost no Sparks, and the check is nobody's task. The cap always holds:
   * other people decide how many items arrive, so nothing lets them spend more. The guard names no `category`: `safety` is not one of the person's.
   */
  safetyGuard(): SafetyGuard {
    this.#safety ??= {
      allows: () => this.#safetyLimit(undefined) === undefined,
      begin: () => this.#beginSafety(),
      record: (usd: number, calls = 1) => this.#recordSafety(usd, calls),
    } as SafetyGuard;
    return this.#safety;
  }

  /** What stops another check now: the account's day (every call in flight held against it), or the check's own cap for the day (the checks in flight held against it). */
  #safetyLimit(held: { readonly usd: number; readonly calls: number } | undefined): "day" | "cap" | undefined {
    const now = this.#host.now();
    if (this.#safetyChecks(now) + this.#safetyInFlight >= SAFETY_CHECKS_PER_DAY) {
      this.#safetyCapped(now);
      return "cap";
    }
    return this.#dayLimit(now, held);
  }

  /** Begins a check, as `begin` begins any paid call: checked and taken in one step, so a day with room for one check lets one through. */
  #beginSafety(): (() => void) | undefined {
    const inFlight = this.#inFlight + this.#safetyInFlight;
    if (this.#safetyLimit({ usd: inFlight * IN_FLIGHT_CALL_USD, calls: inFlight }) !== undefined) {
      return undefined;
    }
    this.#safetyInFlight += 1;
    let open = true;
    return () => {
      if (open) {
        open = false;
        this.#safetyInFlight -= 1;
      }
    };
  }

  /** The checks booked today: the calls of the day's `safety` row. */
  #safetyChecks(now: number): number {
    return readCategoryDays(this.#host.storage.kv.get(CATEGORY_KEY)).days[dayKey(now)]?.safety?.[1] ?? 0;
  }

  /** A check's cost: the day and its `safety` row, nothing else (`safetyGuard`). */
  #recordSafety(usd: number, calls: number): void {
    const now = this.#host.now();
    this.#recordCategory(now, usd, calls, "safety");
    this.#said(now, this.#bookDay(now, usd, calls));
    this.#host.changed?.();
  }

  // The check's cap reached, said once a day and in the log alone: the account's own work goes on.
  #safetyCapped(now: number): void {
    const day = dayKey(now);
    if (this.#host.storage.kv.get(SAFETY_SAID_KEY) === day) {
      return;
    }
    this.#host.log("spend.safety_cap", { day, calls: this.#safetyChecks(now) });
    this.#host.storage.kv.put(SAFETY_SAID_KEY, day);
  }

  /**
   * The guard of one deep import's calls, category `imports`. It allows a call only while the week's Sparks have room (the plan's allowance stays the account's cap),
   * the import's own ledger is under its dollars and calls, and the account's day has room once its ceiling is raised by the import's allowance: the import still asks the
   * account's day, it is only not stopped by what other work left in it. Only a guard made here is raised, and only while `access.ledger()` holds a ledger; every other
   * guard is held to the day's ceiling as before. A booking goes to the account (day, week, category `imports`) as any paid call does, then to the import's ledger. The
   * raise is the whole allowance, not what is left of it, because the day already holds what the import booked today while its earlier days are not in it; the
   * ledger's caps bound the import itself.
   */
  importGuard(access: ImportAccess): ImportGuard {
    const limit = (): ImportLimit | undefined => {
      const held = access.ledger();
      if (held === undefined) {
        return "allowance";
      }
      const week = this.sparksHeld();
      if (week.used >= week.limit) {
        this.#weekLimited(this.sparks());
        return "week";
      }
      if (!(held.usd < held.capUsd && held.calls < held.capCalls)) {
        return "allowance";
      }
      const now = this.#host.now();
      const ceiling = this.#ceiling();
      if (!canSpend(this.#paidDay(now), { usd: ceiling.usd + held.capUsd, calls: ceiling.calls + held.capCalls }, now)) {
        this.#limited(now);
        return "day";
      }
      return undefined;
    };
    return {
      category: "imports",
      limit,
      allows: () => limit() === undefined,
      // The person's own model costs no Sparks or dollars of ours: held to the day's calls with the import's added.
      allowsOwn: () => {
        const held = access.ledger();
        const now = this.#host.now();
        return (
          held !== undefined &&
          held.calls < held.capCalls &&
          canSpend(this.#ledger(now), { usd: Number.POSITIVE_INFINITY, calls: this.#ceiling().calls + held.capCalls }, now)
        );
      },
      record: (usd, calls = 1) => {
        this.record(usd, calls, "imports");
        access.book(Number.isFinite(usd) && usd > 0 ? usd : 0, Number.isFinite(calls) && calls > 0 ? Math.floor(calls) : 0);
      },
    } as ImportGuard;
  }

  /** The Sparks the person holds past their week: what storage kept past the plan is booked from. Whole Sparks, never negative. */
  balance(): number {
    return this.#balance().sparks;
  }

  /**
   * Adds `sparks` to the balance, once for each `ref`: a top-up that is told again (a retried webhook) answers `already` and changes nothing. A whole number of Sparks from 1
   * to `MAX_CREDIT`, and a ref of 1 to 128 printable ASCII characters, else `refused`. The log line has the Sparks and nothing else: no ref, no account.
   */
  credit(sparks: number, ref: string): "credited" | "already" | "refused" {
    if (!(Number.isSafeInteger(sparks) && sparks >= 1 && sparks <= MAX_CREDIT) || !CREDIT_REF.test(ref)) {
      return "refused";
    }
    const held = this.#balance();
    if (held.refs.includes(ref)) {
      return "already";
    }
    this.#host.storage.kv.put(BALANCE_KEY, { sparks: held.sparks + sparks, refs: [...held.refs, ref].slice(-CREDIT_REFS_KEPT) } satisfies Balance);
    this.#host.log("spend.credit", { sparks });
    this.#host.balanceChanged?.();
    return "credited";
  }

  /**
   * Takes `sparks` (a whole number) from the balance for storage kept past the plan, never more than it holds, and writes the dollars to today's `storage` line. Answers what
   * was taken. It is not `record`: it never touches the day's ceiling, the week, the Hub apps' lines or a task's row, since storage is paid from the balance and the week is
   * for the work. What the balance cannot pay is not owed: the caller drops it.
   */
  bookStorage(sparks: number): number {
    const held = this.#balance();
    const want = Number.isFinite(sparks) ? Math.floor(sparks) : 0;
    const taken = Math.max(0, Math.min(want, held.sparks));
    if (taken < 1) {
      return 0;
    }
    this.#host.storage.kv.put(BALANCE_KEY, { sparks: held.sparks - taken, refs: held.refs } satisfies Balance);
    this.#recordCategory(this.#host.now(), taken / SPARKS_PER_USD, 0, "storage");
    this.#host.balanceChanged?.();
    return taken;
  }

  #balance(): Balance {
    const held: unknown = this.#host.storage.kv.get(BALANCE_KEY);
    const record = typeof held === "object" && held !== null ? (held as { sparks?: unknown; refs?: unknown }) : {};
    const sparks = typeof record.sparks === "number" && Number.isSafeInteger(record.sparks) && record.sparks > 0 ? record.sparks : 0;
    const refs = Array.isArray(record.refs)
      ? record.refs.filter((ref): ref is string => typeof ref === "string" && CREDIT_REF.test(ref)).slice(-CREDIT_REFS_KEPT)
      : [];
    return { sparks, refs };
  }

  /** The person's week of Sparks as it stands now, its window begun at the first look if none was. */
  sparks(): SparksWeek {
    const now = this.#host.now();
    const told = this.#told();
    // At a home the plan is the relay's: its own lookup is never the limit. Until the relay has told one the screen keeps showing this place's guess (the client
    // protocol has no unknown plan to show), while `limit` and the day refuse nothing (`#holds`).
    const plan =
      this.#host.relayPlan === true && told?.plan !== undefined && told.weekLimit !== undefined
        ? { id: told.plan, sparksPerWeek: told.weekLimit }
        : this.#host.plan();
    if (told !== undefined) {
      // A week that renewed since the relay last spoke starts at nothing, as the relay's own does at its next booking.
      const window = weekOf(told.start, now);
      return { plan: plan.id, used: window.start === told.start ? told.used : 0, limit: plan.sparksPerWeek, renews: window.renews };
    }
    const week = this.#week(now);
    return { plan: plan.id, used: sparksOf(week.usd), limit: plan.sparksPerWeek, renews: weekOf(week.start, now).renews };
  }

  /**
   * The week as a decision about spending reads it: `sparks()`, but with no limit at all while a home has been told no plan (`#holds`), since its own guess of Free is
   * not a plan and the relay's gateway holds the week then. Every check of the week outside `limit` (an import's calls, a phone call's start) reads this, never `sparks()`.
   */
  sparksHeld(): { readonly used: number; readonly limit: number } {
    const week = this.sparks();
    return this.#holds() ? week : { used: week.used, limit: Number.MAX_SAFE_INTEGER };
  }

  /** Whether the plan's limits hold here: always, but at a home until the relay has told the plan it has, which only the relay's gateway holds the week and the day to. */
  #holds(): boolean {
    return this.#host.relayPlan !== true || this.#told()?.plan !== undefined;
  }

  /** The day's ceiling: the relay's at a home, else the plan's; none until the relay has told it (`#holds`). */
  #ceiling(): Ceiling {
    if (this.#host.relayPlan !== true) {
      return this.#host.ceiling();
    }
    const told = this.#told();
    return told?.dayLimit === undefined || told.dayCalls === undefined
      ? { usd: Number.POSITIVE_INFINITY, calls: Number.POSITIVE_INFINITY }
      : { usd: told.dayLimit / SPARKS_PER_USD, calls: told.dayCalls };
  }

  /**
   * The account's week and day as this ledger holds them, for a relay to tell its runtime (the home spec, rule 28): the rows by category, which a relay's bookings
   * hold under their kind (none names an app there), so a Hub app's row never reaches it.
   */
  ledger(): ToldLedger {
    const now = this.#host.now();
    const week = this.#week(now);
    const today = this.#ledger(now);
    const by: Partial<Record<SparksCategory, number>> = {};
    for (const row of this.split().rows) {
      const category = row.category === "apps" ? "other" : row.category;
      by[category] = (by[category] ?? 0) + row.sparks;
    }
    const told = { start: week.start, used: sparksOf(week.usd), by, day: today.day, daySparks: sparksOf(today.usd), calls: today.calls };
    const plan = this.#host.plan();
    if (plan.known === false) {
      return told;
    }
    const ceiling = this.#host.ceiling();
    return { ...told, plan: plan.id, weekLimit: plan.sparksPerWeek, dayLimit: sparksOf(ceiling.usd), dayCalls: ceiling.calls };
  }

  /**
   * At a home, the account's ledger as its relay told it (the home spec, rule 28): from now on the meter, the rows and the check before a paid call read it, and this
   * ledger's own bookings only the day's calls (`allowsOwn`) and which Hub app the week's work came from. The own week takes the relay's start, so the apps' share it
   * keeps renews with the week the person is shown; what it held of an earlier window goes.
   */
  take(frame: ToldLedger): void {
    const kv = this.#host.storage.kv;
    // Only the ledger's own members are kept, and a frame of another shape is ignored: the home goes on with what it was told before.
    const told = readTold(frame);
    if (told === undefined) {
      return;
    }
    kv.put(TOLD_KEY, told);
    const own = this.#week(this.#host.now());
    if (own.start !== told.start) {
      const kept: Week = own.start > told.start ? { ...own, start: told.start } : { start: told.start, usd: 0, by: {}, apps: {} };
      kv.put(WEEK_KEY, kept);
    }
  }

  #told(): ToldLedger | undefined {
    return readTold(this.#host.storage.kv.get(TOLD_KEY));
  }

  /** The day paid work is held to: the relay's, at a home it told, else this ledger's own. */
  #paidDay(now: number): Ledger {
    const told = this.#told();
    return told === undefined ? this.#ledger(now) : rolled({ day: told.day, usd: told.daySparks / SPARKS_PER_USD, calls: told.calls }, now);
  }

  /**
   * The person's own guard for one kind of work: it asks this ledger whether another call fits and books what the call cost under `category`. For work that is the
   * person's whoever started it, with no run whose work it is; it is a `PersonGuard`, which a layer a task reaches does not take. A run's guards are `booker`'s. It cannot name
   * `tasks` or `browser` (`PersonCategory`): those rows are tasks' work alone, so a desk that is not a task's can never book into them (`shared` is the named exception).
   */
  as(category: PersonCategory): PersonGuard {
    return this.#guard(category, undefined, undefined) as PersonGuard;
  }

  /**
   * The guard of a layer the account keeps one of for every task and for the person's own work (a judge, a Composio client, the box's seconds for those holding it with no task):
   * a booking made under `inRun` is that task's, whatever category it names, and one made outside is the person's alone. The one door by which a task category is named without a task's
   * guard, and what it books is owned where it is kept (`record`), so what it books under a task is on the task's row.
   */
  shared(category: SparksCategory): PersonGuard {
    return this.#guard(category, undefined, undefined) as PersonGuard;
  }

  /**
   * The guards of one piece of work, a category at a time, for the Hub app `app` it came from (none, for the person's own): the one place a run's guards are made, from
   * the work's source (`run-work.ts`), so the app is fixed once, where the work is made, and no layer can book without it. Each is a `RunGuard`, which every paid layer a
   * task reaches takes. The app's booking is also the person's: what it costs their Sparks and what the app is shown to cost are one number. With `runId`, every booking the
   * guard makes is that task's (`record`).
   */
  booker(app: string | undefined, runId?: string): Booker {
    return (category) => this.#guard(category, app, runId) as RunGuard;
  }

  /** The person's own work's guards, a category at a time: a turn's and a routine's pictures and clips, which no run's work is. */
  own(): PersonBooker {
    return (category) => this.as(category);
  }

  /** Runs `work` as the work of the task `runId`: what a shared guard (`shared`) books while it runs is the task's, on its row. */
  inRun<T>(runId: string, work: () => T): T {
    return this.#scope.run(runId, work);
  }

  /**
   * `client`, whose methods book through a guard shared by every task (one Composio client for each ledger guard), as the work of the task `runId`: each call runs under
   * `inRun`, so what it books is the task's.
   */
  scoped<C extends object>(runId: string, client: C): C {
    return new Proxy(client, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? (...args: unknown[]) => this.inRun(runId, () => Reflect.apply(value, target, args)) : value;
      },
    });
  }

  /** The guard a task's guard (`booker` with a task) is made from and the task it is for; none for any other guard. */
  originOf(guard: SpendGuard): { readonly base: RunGuard; readonly runId: string } | undefined {
    return this.#origins.get(guard);
  }

  /** Everything booked for the task `runId` so far, in dollars, as its row has it; none when nothing was, */
  spentOn(runId: string): number | undefined {
    return this.#readRows().get(runId);
  }

  #guard(category: SparksCategory, app: string | undefined, runId: string | undefined): SpendGuard {
    const key = app === undefined ? category : `${category}:${app}`;
    let base = this.#guards.get(key);
    if (base === undefined) {
      base = {
        category,
        allows: () => this.allows(),
        allowsOwn: () => this.allowsOwn(),
        begin: () => this.begin(),
        stops: () => this.stops(),
        record: (usd, calls = 1) => this.record(usd, calls, category, app),
      };
      this.#guards.set(key, base);
    }
    if (runId === undefined || runId === "") {
      return base;
    }
    const taskKey = `${key}|${runId}`;
    let guard = this.#runGuards.get(taskKey);
    if (guard === undefined) {
      guard = { ...base, runId, record: (usd: number, calls = 1) => this.record(usd, calls, category, app, runId) } as RunGuard;
      this.#origins.set(guard, { base: base as RunGuard, runId });
    } else {
      // The newest last: the oldest go past the most kept.
      this.#runGuards.delete(taskKey);
    }
    this.#runGuards.set(taskKey, guard);
    while (this.#runGuards.size > RUN_ROWS) {
      const oldest = this.#runGuards.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#runGuards.delete(oldest);
    }
    return guard;
  }

  /** The week's Sparks by row (the Hub apps' work is the `apps` row), largest first, adding up to the week's Sparks used exactly. */
  breakdown(): readonly SparksCategoryUse[] {
    return this.split().rows;
  }

  /** The week's rows and the apps that make the `apps` row up, read at one instant (`sparksSplit`). */
  split(): SparksSplit {
    const now = this.#host.now();
    const week = this.#week(now);
    const told = this.#told();
    if (told === undefined) {
      return sparksSplit(week.by ?? {}, week.apps ?? {}, week.usd);
    }
    if (weekOf(told.start, now).start !== told.start) {
      return { rows: [], apps: [] };
    }
    // The relay's categories hold the Hub apps' work under its kind: what this ledger booked for an app is taken out of its kind and shown as the app's.
    const by: Partial<Record<SparksCategory, number>> = {};
    let usd = 0;
    for (const category of sparksCategories) {
      const relayUsd = (told.by[category] ?? 0) / SPARKS_PER_USD;
      usd += relayUsd;
      const own = round9(relayUsd - (week.appsBy?.[category] ?? 0));
      if (own > 0) {
        by[category] = own;
      }
    }
    return sparksSplit(by, week.apps ?? {}, usd, told.used);
  }

  /**
   * Books a call or search against the day, under what it was for. A cost that isn't a positive number counts as nothing; the call still counts. The
   * category is kept by the day and by the week as a number alone: the work's kind, its dollars and how many calls, never what it was about. `app` names the
   * Hub tool app the work came from, kept the same way, as its id and numbers alone.
   */
  record(usd: number, calls: number, named: SparksCategory, app?: string, runId?: string): void {
    const now = this.#host.now();
    // The one place a booking's owner is decided, and where the task's row and the week's rows are written together: the task it was made for (its guard's, or the one in scope), and
    // in a way that keeps a record a task's Chat is its Tasks, so a task books no Chat (`filed`). Nothing of it in the default mode.
    const owner = this.#owner(runId);
    const category = owner !== undefined && named === "chat" ? "tasks" : named;
    this.#recordCategory(now, usd, calls, category);
    const next = this.#bookDay(now, usd, calls);
    if (Number.isFinite(usd) && usd > 0) {
      this.#bookWeek(now, usd, category, app);
      if (owner !== undefined) {
        this.#bookRun(owner, usd);
      }
      this.#weekLow();
    }
    this.#said(now, next);
    if (Number.isFinite(usd) && usd > 0) {
      this.#host.counted?.(usd, category);
    }
    // The app's own line is booked last, after the day and the week that hold the person's ceiling: were its write to fail, the ceiling would still hold.
    if (app !== undefined) {
      this.#apps.book(app, usd, calls);
      this.#host.booked?.(app);
      this.#armRetell(now);
    }
    this.#host.changed?.();
    if (owner !== undefined && Number.isFinite(usd) && usd > 0) {
      this.#costMoved(owner);
    }
  }

  /** Adds a booking to the day's ledger, saying the day that ended first; the day as it now stands. The lines it passes are the caller's to say (`#said`). */
  #bookDay(now: number, usd: number, calls: number): Ledger {
    const held = this.#held();
    if (held !== undefined && held.day !== dayKey(now) && held.calls > 0) {
      this.#host.log("spend.day", { day: held.day, usd: held.usd, calls: held.calls, final: true });
    }
    const next = spend(rolled(held ?? emptyLedger(now), now), usd, calls, now);
    this.#host.storage.kv.put(LEDGER_KEY, next);
    return next;
  }

  /** The task a booking is for: the task of the guard it was made through, else the task in scope (`inRun`); none otherwise. */
  #owner(runId: string | undefined): string | undefined {
    const owner = runId ?? this.#scope.getStore();
    return owner === undefined || owner === "" ? undefined : owner;
  }

  /** Tells the host the task's row moved; what it does with it never fails the booking. */
  #costMoved(runId: string): void {
    try {
      this.#host.costMoved?.(runId);
    } catch {
      // The booking is made: a record that is repriced late is repriced by the next booking or not at all, never by failing this one.
    }
  }

  /** The task's row, as it stands: numbers and the run's id alone. The task booked last moves to the end, and the oldest go past the most kept. */
  #bookRun(runId: string, usd: number): void {
    const rows = this.#readRows();
    const was = rows.get(runId) ?? 0;
    rows.delete(runId);
    rows.set(runId, round9(was + usd));
    while (rows.size > RUN_ROWS) {
      const oldest = rows.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      rows.delete(oldest);
    }
    this.#host.storage.kv.put(RUNS_KEY, [...rows]);
  }

  /** The rows as kept, read once. The rows an older version kept under another key are taken in once, and that key dropped. */
  #readRows(): Map<string, number> {
    if (this.#rows === undefined) {
      const kv = this.#host.storage.kv;
      const held: unknown = kv.get(RUNS_KEY);
      const old: unknown = held === undefined ? kv.get(OLD_TALLY_KEY) : undefined;
      this.#rows = new Map(readRunRows(held ?? old));
      if (held === undefined && old !== undefined) {
        kv.put(RUNS_KEY, [...this.#rows]);
        kv.delete(OLD_TALLY_KEY);
      }
    }
    return this.#rows;
  }

  // Adds a booking of some dollars to the week: under its category, or its Hub app's, with the category the app's booking named kept beside it.
  #bookWeek(now: number, usd: number, category: SparksCategory, app: string | undefined): void {
    const week = this.#week(now);
    const whole = completed(week.by ?? {}, week.apps ?? {}, week.usd);
    const by: Partial<Record<SparksCategory, number>> = { ...whole.by };
    const apps: Record<string, number> = { ...whole.apps };
    const appsBy: Partial<Record<SparksCategory, number>> = { ...week.appsBy };
    // The work of a Hub app is the app's in the week, whatever its kind; one past the most an account lists is told under its category, so nothing is lost.
    if (app !== undefined && isAppId(app) && (apps[app] !== undefined || Object.keys(apps).length < MOST_APPS)) {
      apps[app] = round9((apps[app] ?? 0) + usd);
      appsBy[category] = round9((appsBy[category] ?? 0) + usd);
    } else {
      by[category] = round9((by[category] ?? 0) + usd);
    }
    const kept: Week = { start: week.start, usd: round9(week.usd + usd), by, apps, ...(Object.keys(appsBy).length === 0 ? {} : { appsBy }) };
    this.#host.storage.kv.put(WEEK_KEY, kept);
  }

  // An app's week figure is the person's Sparks week's, which starts over at their own renewal, and nothing is booked at that moment to tell the devices
  // again. So the end of a week an app booked in is kept (a number in the object's storage, as a restart changes nothing) and the object woken for it: the
  // one place the renewal is noticed is `retellDue`, which the alarm reads. Only the first booking of a window writes it.
  #armRetell(now: number): void {
    const week = this.#week(now);
    const at = weekOf(week.start, now).renews;
    if (this.#host.storage.kv.get(RETELL_KEY) !== at) {
      this.#host.storage.kv.put(RETELL_KEY, at);
    }
    this.#host.wakeAt?.(at);
  }

  /** The end of the week an app booked in, while the devices have yet to be told the figures start over: for the alarm to ask a wake at, before anything else it does. */
  retellAt(): number | undefined {
    const held: unknown = this.#host.storage.kv.get(RETELL_KEY);
    return typeof held === "number" ? held : undefined;
  }

  /**
   * Whether the week an app booked in has renewed since the devices were told its figures, so they must be told again (the figures start over). Reading it
   * answers once: the mark is cleared, and the next app booking of the new window sets the next.
   */
  retellDue(): boolean {
    const at = this.retellAt();
    if (at === undefined || at > this.#host.now()) {
      return false;
    }
    this.#host.storage.kv.delete(RETELL_KEY);
    return true;
  }

  /** The day as it stands: for the log and the tests. */
  today(): Ledger {
    return this.#ledger(this.#host.now());
  }

  // The window that holds `now`: kept as it was while it lasts, started anew (its dollars gone) once its week is over, begun at the first look for a
  // person who has none. A stored value of another shape counts as a window begun now, so a bad value can only give a week back, never take one.
  #week(now: number): Week {
    const held: unknown = this.#host.storage.kv.get(WEEK_KEY);
    const record = typeof held === "object" && held !== null ? (held as Partial<Week>) : undefined;
    const start = record?.start;
    const usd = record?.usd;
    const by = readBy(record?.by);
    const apps = readApps(record?.apps);
    const appsBy = readBy(record?.appsBy);
    if (typeof start !== "number" || !Number.isSafeInteger(start) || typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) {
      const begun: Week = { start: now, usd: 0, by: {}, apps: {} };
      this.#host.storage.kv.put(WEEK_KEY, begun);
      return begun;
    }
    const window = weekOf(start, now);
    if (window.start === start) {
      return { start, usd, by, apps, appsBy };
    }
    const renewed: Week = { start: window.start, usd: 0, by: {}, apps: {} };
    this.#host.storage.kv.put(WEEK_KEY, renewed);
    return renewed;
  }

  // Adds a booking to its day's category, and says the days that ended.
  #recordCategory(now: number, usd: number, calls: number, category: LedgerCategory): void {
    if (!(Number.isFinite(usd) && usd > 0) && !(Number.isFinite(calls) && calls >= 1)) {
      return;
    }
    const today = dayKey(now);
    const held = readCategoryDays(this.#host.storage.kv.get(CATEGORY_KEY));
    const days: Record<string, DayCategories> = { ...held.days };
    const said = this.#sayEndedDays(days, held.said, today);
    const cost = Number.isFinite(usd) && usd > 0 ? usd : 0;
    const count = Number.isFinite(calls) && calls > 0 ? Math.floor(calls) : 0;
    const before = days[today]?.[category] ?? [0, 0];
    days[today] = { ...days[today], [category]: [round9(before[0] + cost), before[1] + count] };
    const kept = Object.keys(days).sort().slice(-CATEGORY_DAYS_KEPT);
    this.#host.storage.kv.put(CATEGORY_KEY, { days: Object.fromEntries(kept.map((day) => [day, days[day] ?? {}])), said } satisfies CategoryDays);
  }

  // One `spend.category` line for each category that spent in each day before `today` that has not been said, once; the latest day said.
  #sayEndedDays(days: Readonly<Record<string, DayCategories>>, said: string, today: string): string {
    let latest = said;
    for (const day of Object.keys(days).sort()) {
      if (day >= today || day <= said) {
        continue;
      }
      for (const category of LEDGER_CATEGORIES) {
        const [usd, calls] = days[day]?.[category] ?? [0, 0];
        if (usd > 0 || calls > 0) {
          this.#host.log("spend.category", { day, category, micro_usd: Math.round(usd * 1_000_000), usd: round9(usd), calls });
        }
      }
      latest = day;
    }
    return latest;
  }

  #held(): Ledger | undefined {
    return readLedger(this.#host.storage.kv.get(LEDGER_KEY));
  }

  #ledger(now: number): Ledger {
    return rolled(this.#held() ?? emptyLedger(now), now);
  }

  #saidToday(now: number): Said {
    const held: unknown = this.#host.storage.kv.get(SAID_KEY);
    if (typeof held === "object" && held !== null) {
      const { day, steps, alerted, limited } = held as Partial<Said>;
      if (day === dayKey(now) && typeof steps === "number" && typeof alerted === "boolean" && typeof limited === "boolean") {
        return { day, steps, alerted, limited };
      }
    }
    return { day: dayKey(now), steps: 0, alerted: false, limited: false };
  }

  // The lines a day makes: one `spend.day` at each LOG_STEP_USD it passes, and once the alert value is passed, one alert.
  #said(now: number, ledger: Ledger): void {
    const said = this.#saidToday(now);
    const steps = Math.floor(ledger.usd / LOG_STEP_USD);
    let next = said;
    if (steps > said.steps) {
      this.#host.log("spend.day", { day: ledger.day, usd: ledger.usd, calls: ledger.calls, final: false });
      next = { ...next, steps };
    }
    const alertUsd = this.#host.alertUsd ?? this.#ceiling().usd * ALERT_FRACTION;
    if (!said.alerted && ledger.usd >= alertUsd) {
      this.#host.log("spend.alert", { day: ledger.day, usd: ledger.usd, calls: ledger.calls, alert_usd: alertUsd });
      this.#host.alert("account_alert");
      next = { ...next, alerted: true };
    }
    if (next !== said) {
      this.#host.storage.kv.put(SAID_KEY, next);
    }
  }

  // The day's ceiling reached, said once a day.
  #limited(now: number): void {
    const said = this.#saidToday(now);
    if (said.limited) {
      return;
    }
    const ledger = this.#ledger(now);
    const ceiling = this.#ceiling();
    this.#host.log("spend.limit", { day: ledger.day, usd: ledger.usd, calls: ledger.calls, ceiling_usd: ceiling.usd, ceiling_calls: ceiling.calls });
    this.#host.alert("account_limit");
    this.#host.storage.kv.put(SAID_KEY, { ...said, limited: true } satisfies Said);
  }

  // The week past `WEEK_LOW_AT` of its Sparks, told the person once a window, before it runs out: only where this ledger holds the week (`#holds`).
  #weekLow(): void {
    if (this.#host.weekLow === undefined || !this.#holds()) {
      return;
    }
    const week = this.sparks();
    if (!(week.limit > 0 && week.used >= week.limit * WEEK_LOW_AT && week.used < week.limit)) {
      return;
    }
    const start = week.renews - WEEK_MS;
    if (this.#host.storage.kv.get(WEEK_LOW_KEY) === start) {
      return;
    }
    this.#host.storage.kv.put(WEEK_LOW_KEY, start);
    this.#host.log("sparks.low", { plan: week.plan, used: week.used, limit: week.limit, renews: week.renews });
    try {
      this.#host.weekLow(week);
    } catch {
      // The line is the host's to say; a failure to say it never fails the booking.
    }
  }

  // The week's Sparks used up, said once a window and in the log alone: a person who has used their week is in an expected state, not a fault.
  #weekLimited(week: SparksWeek): void {
    const start = week.renews - WEEK_MS;
    if (this.#host.storage.kv.get(WEEK_SAID_KEY) === start) {
      return;
    }
    this.#host.log("sparks.out", { plan: week.plan, used: week.used, limit: week.limit, renews: week.renews });
    this.#host.storage.kv.put(WEEK_SAID_KEY, start);
  }
}
