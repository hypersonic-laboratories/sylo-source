// What each Hub tool app's AI calls cost the person, by UTC day: numbers only, in the object's own storage, beside the account's categories
// (`../account-spend.ts`, `docs/architecture/sparks-usage.md`). The dollars are booked once in the account's ledger, in the week as the app's (`../account-spend.ts`); this is the same
// booking by UTC day, for today's figure and the team's line, so the person can see which app spent. Sparks are those dollars at the account's one rate, never a price of its own.
import { dayKey } from "@sylo/loop/extract";
import { MAX_APP_ID, NAME } from "@sylo/protocol/client/apps";
import type { Log } from "../log.ts";
import { sparksOf } from "../sparks.ts";

/** The last days of spend kept by app. */
export const APP_SPEND_DAYS_KEPT = 14;
/** The most apps one day holds: a record lists at most this many (client protocol, rule 836), so a day's lines cannot grow past it. */
export const MOST_APPS = 32;
const KEY = "hubapp.spend";
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
export const isAppId = (id: string): boolean => id.length >= 1 && id.length <= MAX_APP_ID && NAME.test(id);

type DayApps = Readonly<Record<string, readonly [usd: number, calls: number]>>;
interface Held {
  readonly days: Readonly<Record<string, DayApps>>;
  readonly said: string;
}

export interface SpendStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

function readDay(held: unknown): DayApps {
  const apps: Record<string, readonly [number, number]> = {};
  if (typeof held === "object" && held !== null) {
    for (const [app, pair] of Object.entries(held).slice(0, MOST_APPS)) {
      if (isAppId(app) && Array.isArray(pair) && pair.length === 2 && pair.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) {
        apps[app] = [pair[0] as number, pair[1] as number];
      }
    }
  }
  return apps;
}

function read(held: unknown): Held {
  const record = typeof held === "object" && held !== null ? (held as { days?: unknown; said?: unknown }) : {};
  const stored = typeof record.days === "object" && record.days !== null ? Object.entries(record.days) : [];
  return {
    days: Object.fromEntries(stored.filter(([day]) => DAY.test(day)).map(([day, each]) => [day, readDay(each)])),
    said: typeof record.said === "string" ? record.said : "",
  };
}

const round9 = (n: number): number => Math.round(n * 1e9) / 1e9;

export class AppSpendLog {
  readonly #kv: SpendStorage;
  readonly #now: () => number;
  readonly #log: Log;

  constructor(kv: SpendStorage, now: () => number, log: Log) {
    this.#kv = kv;
    this.#now = now;
    this.#log = log;
  }

  /** Books one AI call's dollars and calls under `app` for today, and says the days that ended since the last booking. A bad number counts as nothing. */
  book(app: string, usd: number, calls: number): void {
    if (!isAppId(app)) {
      return;
    }
    const cost = Number.isFinite(usd) && usd > 0 ? usd : 0;
    const count = Number.isFinite(calls) && calls > 0 ? Math.floor(calls) : 0;
    if (cost === 0 && count === 0) {
      return;
    }
    const today = dayKey(this.#now());
    const held = read(this.#kv.get(KEY));
    const days: Record<string, DayApps> = { ...held.days };
    const said = this.#sayEndedDays(days, held.said, today);
    const apps = days[today] ?? {};
    if (apps[app] === undefined && Object.keys(apps).length >= MOST_APPS) {
      return;
    }
    const before = apps[app] ?? [0, 0];
    days[today] = { ...apps, [app]: [round9(before[0] + cost), before[1] + count] };
    const kept = Object.keys(days).sort().slice(-APP_SPEND_DAYS_KEPT);
    this.#kv.put(KEY, { days: Object.fromEntries(kept.map((day) => [day, days[day] ?? {}])), said } satisfies Held);
  }

  /** The Sparks of `app`'s work today (the UTC day), from the dollars kept, at the account's own rate. The week's are the person's Sparks week's (`AccountSpend.appSparks`). */
  today(app: string): number {
    return sparksOf(read(this.#kv.get(KEY)).days[dayKey(this.#now())]?.[app]?.[0] ?? 0);
  }

  // One `hubapp.spend` line for each app that spent in each day before `today` that has not been said, once; the latest day said.
  #sayEndedDays(days: Readonly<Record<string, DayApps>>, said: string, today: string): string {
    let latest = said;
    for (const day of Object.keys(days).sort()) {
      if (day >= today || day <= said) {
        continue;
      }
      for (const [app, [usd, calls]] of Object.entries(days[day] ?? {})) {
        if (usd > 0 || calls > 0) {
          this.#log("hubapp.spend", { day, app, micro_usd: Math.round(usd * 1_000_000), usd: round9(usd), calls });
        }
      }
      latest = day;
    }
    return latest;
  }
}
