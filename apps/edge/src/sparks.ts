// Sparks: the one unit of a person's usage allowance. Every paid call, search, picture and minute of browser box the person's work causes books its
// dollars into one weekly ledger (`account-spend.ts`), and Sparks are those dollars at a fixed rate. The allowance is by plan, renews on the person's
// own 7-day window and does not carry over. The daily dollar ceiling (`ACCOUNT_SPEND`) stays beside it as the guard against a runaway day.

import { acceptsDevTokens, readDeployment } from "./env.ts";
import { isAccountId } from "./sylo-name.ts";

/** Sparks to the dollar of metered cost: the free plan's 250,000,000 Sparks a week are $1 of paid work, Plus's 1.25B are $5. */
export const SPARKS_PER_USD = 250_000_000;

export const PLAN_IDS = ["free", "plus", "pro", "max"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/** What each plan gives a week, in Sparks. */
export const PLANS: Readonly<Record<PlanId, { readonly sparksPerWeek: number }>> = Object.freeze({
  free: Object.freeze({ sparksPerWeek: 250_000_000 }),
  plus: Object.freeze({ sparksPerWeek: 1_250_000_000 }),
  pro: Object.freeze({ sparksPerWeek: 5_000_000_000 }),
  max: Object.freeze({ sparksPerWeek: 10_000_000_000 }),
});

export const WEEK_MS = 7 * 24 * 60 * 60_000;

/** What R2 charges for a gigabyte (1e9 bytes) kept a month, and what storage kept past the plan is booked at: twice it. */
export const STORAGE_USD_PER_GB_MONTH = 0.015;
export const STORAGE_MARKUP = 2;
/** Sparks a byte kept past the plan costs a day (a month of 30 days): 250,000 Sparks a GB a day, 7,500,000 a GB a month. */
export const STORAGE_SPARKS_PER_BYTE_DAY = (STORAGE_USD_PER_GB_MONTH * STORAGE_MARKUP * SPARKS_PER_USD) / 30 / 1e9;
/** The most bytes past the plan a balance is told to the backend as carrying (the backend's own bound, rule 176). */
export const STORAGE_EXTRA_MAX = 1_000_000_000_000;
/** What the backend keeps inside a plan's storage for what only the object holds (backend API, rule 79); the edge's copy of that constant, held equal to it by a test. */
export const STORAGE_RESERVE = 792_723_456;
/** The reserve once the account's documents are held at the backend as blobs (rule 79 from 1.47, `docs: "blobs"` of rule 176); held equal to the backend's by the same test. */
export const STORAGE_RESERVE_BLOBS = 524_288_000;

/** The most account ids `ADMIN_ACCOUNTS` names, as `DEBUG_ACCOUNTS` caps its own. */
const MAX_ADMIN_ACCOUNTS = 16;
/** An id as a local edge may name a Sylo by: a dev user's as well as an account's. */
const LOCAL_ID = /^[A-Za-z0-9_-]{1,128}$/u;

/** The bindings the allowance reads. */
export interface SparksEnv {
  /** Sparks a week on the free plan instead of `PLANS.free`: a whole number above 0. Unset or anything else, the plan's own. */
  readonly SPARKS_FREE_WEEKLY?: string;
  /** Accounts on the Max plan whatever the backend says, account ids apart by commas, semicolons, spaces or new lines (a Worker secret, at most 16); unset, none. `readAdminConfig`. */
  readonly ADMIN_ACCOUNTS?: string;
  /** Test accounts whose spend ceiling is raised, account ids as `ADMIN_ACCOUNTS` takes them (a Worker secret, at most 16); read only on staging and locally. `spendTestLimits`. */
  readonly SPEND_TEST_ACCOUNTS?: string;
  /** The day's dollar ceiling of those accounts: a number above 0 and at most `SPEND_TEST_DAY_MAX_USD`; unset or anything else, `SPEND_TEST_DAY_USD`. */
  readonly SPEND_TEST_DAY_USD?: string;
  /** The deployment, which says what an id may be: only an account's anywhere but locally, where dev users have Sylos too. */
  readonly SYLO_ENV?: string;
}

/**
 * `ADMIN_ACCOUNTS` as read: the accounts it names, and how many of its entries name none. Entries are taken the way people paste a list, apart
 * by commas, semicolons, spaces or new lines, each with its quotes or brackets and a `.main` slot (an object's name) taken off. Outside a local
 * edge an entry must be an account's whole id (`isAccountId`: 43 characters, 32 bytes), so a cut-off paste or a word beside an id is caught, not
 * taken as an id no account has. A secret's value can't be read back, so an entry that still isn't an id, or a 17th different one, is counted
 * rather than dropped in silence: a deployment with any fails its health check (`main.ts`), instead of quietly putting everyone it meant on Free.
 */
export function readAdminConfig(env: SparksEnv): { readonly accounts: ReadonlySet<string>; readonly skipped: number } {
  const entries = (env.ADMIN_ACCOUNTS ?? "")
    .split(/[\s,;]+/u)
    .map((each) => each.replace(/^["'[\]]+|["'[\]]+$/gu, "").replace(/\.main$/u, ""))
    .filter((each) => each !== "");
  const local = acceptsDevTokens(readDeployment(env.SYLO_ENV));
  const ids = entries.filter((each) => (local ? LOCAL_ID.test(each) : isAccountId(each)));
  // An id written twice is one account: only the different ones count toward the 16.
  const unique = [...new Set(ids)];
  return {
    accounts: new Set(unique.slice(0, MAX_ADMIN_ACCOUNTS)),
    skipped: entries.length - ids.length + Math.max(0, unique.length - MAX_ADMIN_ACCOUNTS),
  };
}

/** The day's dollars of a listed test account when `SPEND_TEST_DAY_USD` says none, and the most it may say: the override is always a number, never unlimited. */
export const SPEND_TEST_DAY_USD = 200;
export const SPEND_TEST_DAY_MAX_USD = 1000;

/**
 * The raised limits of a test account, or undefined: the day's dollars, and a week of seven such days in Sparks. Only staging and locally honour `SPEND_TEST_ACCOUNTS`:
 * production, a home and an unknown deployment ignore it whatever it holds (`spendTestIgnored` says so once), so no account there ever has more than its plan's ceiling.
 */
export function spendTestLimits(account: string | undefined, env: SparksEnv): { readonly usd: number; readonly sparksPerWeek: number } | undefined {
  const deployment = readDeployment(env.SYLO_ENV);
  if (account === undefined || (deployment !== "staging" && deployment !== "local")) {
    return undefined;
  }
  if (!readAdminAccounts({ ADMIN_ACCOUNTS: env.SPEND_TEST_ACCOUNTS ?? "", SYLO_ENV: deployment }).has(account)) {
    return undefined;
  }
  const said = Number(env.SPEND_TEST_DAY_USD);
  const usd = /^[0-9]+(\.[0-9]+)?$/u.test(env.SPEND_TEST_DAY_USD ?? "") && said > 0 && said <= SPEND_TEST_DAY_MAX_USD ? said : SPEND_TEST_DAY_USD;
  return { usd, sparksPerWeek: sparksOf(usd * 7) };
}

/** Whether the list is set where it is not honoured, for one content-free log line: it names no account and no count. */
export function spendTestIgnored(env: SparksEnv): boolean {
  const deployment = readDeployment(env.SYLO_ENV);
  return deployment !== "staging" && deployment !== "local" && (env.SPEND_TEST_ACCOUNTS ?? "").trim() !== "";
}

/** The accounts `ADMIN_ACCOUNTS` names: well-formed ids only, the first 16. */
export function readAdminAccounts(env: SparksEnv): ReadonlySet<string> {
  return readAdminConfig(env).accounts;
}

/**
 * The plan a person is on: `known`, the plan the backend last said (`plan-read.ts`), or Free where none has been read, and Max for an account the
 * deployment names in `ADMIN_ACCOUNTS`. `account` is the person's account id as the object knows it.
 */
export function sparksPlan(account: string | undefined, env: SparksEnv, known?: PlanId): PlanId {
  return account !== undefined && readAdminAccounts(env).has(account) ? "max" : (known ?? "free");
}

/** What all of one person's paid work may cost in a UTC day on the Max plan, in place of the Free ceiling (`ACCOUNT_SPEND`). */
export const MAX_PLAN_DAY = Object.freeze({ usd: 20, calls: 20_000 });

/** A plan's Sparks a week, with the free plan's overridden by `SPARKS_FREE_WEEKLY` where that is a whole number above 0. */
export function weeklySparks(plan: PlanId, env: SparksEnv): number {
  if (plan === "free" && env.SPARKS_FREE_WEEKLY !== undefined && /^[1-9][0-9]{0,15}$/u.test(env.SPARKS_FREE_WEEKLY)) {
    return Number(env.SPARKS_FREE_WEEKLY);
  }
  return PLANS[plan].sparksPerWeek;
}

/** Dollars of real cost as Sparks, rounded up so work that cost anything is never free. A bad number is nothing. */
export function sparksOf(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) {
    return 0;
  }
  // Six places of dollars first, so float dust (0.14 * 1000) does not tip a whole Spark.
  return Math.ceil(Number((usd * SPARKS_PER_USD).toFixed(6)));
}

/** The window that holds `now`, given the start of any window of this person's (earlier or the current one): its start, and when it renews. */
export function weekOf(start: number, now: number): { readonly start: number; readonly renews: number } {
  const windows = now > start ? Math.floor((now - start) / WEEK_MS) : 0;
  const first = start + windows * WEEK_MS;
  return { start: first, renews: first + WEEK_MS };
}
