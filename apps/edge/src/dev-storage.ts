// The developer route for the caller's own storage past the plan (`POST /dev/storage`): on local and staging only, never production, and only on the caller's own Sylo,
// so a person can see in minutes what takes a month in life. It sets the staging account's test limit, credits or sets its Sparks balance, and moves the last
// look back some days so the next one books them. The balance it makes buys nothing but kept bytes: no money, no email, no one else's account.
import type { DocsStatus } from "./files/docs-move.ts";
import type { StorageOverage, StorageOverageNow } from "./files/storage-overage.ts";
import { extraOf } from "./files/storage-overage.ts";

/** The most Sparks one `credit` of the route adds: 40 dollars. */
export const DEV_CREDIT_MAX = 10_000_000_000;
/** The most a `balance` the route sets may hold. */
export const DEV_BALANCE_MAX = 100_000_000_000;
/** The smallest test limit the backend takes (rule 176). */
const DEV_LIMIT_MIN = 1_000_000;
const DEV_DAYS_MAX = 31;

export interface StorageAsk {
  /** A number sets the account's test limit in bytes; null clears it. */
  readonly limit?: number | null;
  readonly credit?: number;
  readonly balance?: number;
  readonly days?: number;
}

/** What the route answers: the Sparks balance, the bytes kept past the plan, what that costs over 30 days, the bytes past the plan the balance carries and whether a save waits. */
export interface StorageState {
  readonly balance: number;
  readonly over: number;
  readonly monthly: number;
  readonly extra: number;
  readonly held: boolean;
  /** False when the backend did not take a test limit, or the storage could not be looked at now (keys not held). */
  readonly looked: boolean;
  /** Where the move of documents and pictures into backend blobs stands (counts alone), where this Sylo makes it. */
  readonly docs?: DocsStatus;
}

/** Each member the route takes, and the least and most whole number it may be. */
const RANGES: Readonly<Record<string, readonly [low: number, high: number] | undefined>> = Object.freeze({
  limit: [DEV_LIMIT_MIN, Number.MAX_SAFE_INTEGER] as const,
  credit: [1, DEV_CREDIT_MAX] as const,
  balance: [0, DEV_BALANCE_MAX] as const,
  days: [1, DEV_DAYS_MAX] as const,
});

const whole = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= low && value <= high;

/** What a `POST` asks, or `malformed` for a body that is not a JSON object of these members alone. */
export function readStorageAsk(body: string): StorageAsk | "malformed" {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return "malformed";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "malformed";
  }
  const ask: { limit?: number | null; credit?: number; balance?: number; days?: number } = {};
  for (const [name, each] of Object.entries(value)) {
    const range = RANGES[name];
    if (range === undefined || !(whole(each, range[0], range[1]) || (name === "limit" && each === null))) {
      return "malformed";
    }
    Object.assign(ask, { [name]: each });
  }
  return ask;
}

export interface DevStorageDeps {
  readonly spend: {
    balance(): number;
    credit(sparks: number, ref: string): "credited" | "already" | "refused";
    bookStorage(sparks: number): number;
  };
  readonly overage: Pick<StorageOverage, "testLimit" | "rewind">;
  /** A look at the storage, which books what was kept from the balance and tells the backend; undefined where it cannot be made now. */
  readonly look: () => Promise<StorageOverageNow | undefined>;
  readonly now: () => number;
  /** The move of documents into blobs, as `DocsMove.status` tells it; none where it is not made. */
  readonly docs?: () => DocsStatus;
}

/** Applies the ask in a fixed order (limit, balance, credit, days) and answers where the storage stands. */
export async function devStorage(ask: StorageAsk, deps: DevStorageDeps): Promise<StorageState> {
  let told = true;
  if (ask.limit !== undefined) {
    told = await deps.overage.testLimit(ask.limit);
  }
  if (ask.balance !== undefined) {
    const have = deps.spend.balance();
    if (ask.balance > have) {
      deps.spend.credit(ask.balance - have, `dev:set:${deps.now()}`);
    } else if (ask.balance < have) {
      deps.spend.bookStorage(have - ask.balance);
    }
  }
  if (ask.credit !== undefined) {
    deps.spend.credit(ask.credit, `dev:${deps.now()}`);
  }
  if (ask.days !== undefined) {
    deps.overage.rewind(ask.days);
  }
  const seen = await deps.look();
  const balance = deps.spend.balance();
  return {
    balance,
    over: seen?.bytes ?? 0,
    monthly: seen?.monthly ?? 0,
    extra: extraOf(balance),
    held: seen?.held ?? false,
    looked: told && seen !== undefined,
    ...(deps.docs === undefined ? {} : { docs: deps.docs() }),
  };
}
