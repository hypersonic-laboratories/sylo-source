// The day ceiling of a standalone server: how `SPEND_DAY_USD` reads, and the account's ledger holding each account to it, with a week that never runs out and
// no plan read from anyone.
import { ACCOUNT_SPEND } from "@sylo/loop/extract";
import { describe, expect, it } from "vitest";
import { AccountSpend, type AccountSpendHost, type SpendLimit } from "../account-spend.ts";
import { MAX_PLAN_DAY, WEEK_MS } from "../sparks.ts";
import { servicesFor } from "./choose.ts";
import type { PlanSource } from "./services.ts";
import { CONFIGURED_PLAN, DEFAULT_SPEND_DAY_USD, type PlanSaid, planSaidBy, readSpendDay, SPEND_DAY_CALLS_PER_USD, spendDayOf } from "./spend-day.ts";

const START = Date.UTC(2026, 11, 14, 12);
const DAY = 86_400_000;

/** A place's own plan lookup that must never be read where the day is configured: no backend's `get_plan`, no `ADMIN_ACCOUNTS`. */
const UNREAD: PlanSaid = {
  ceiling: () => {
    throw new Error("the place's own ceiling was read");
  },
  plan: () => {
    throw new Error("the place's own plan was read");
  },
};

/** An account's ledger on a place whose plan source is `source`, in memory, with its clock. */
function ledger(source: PlanSource, own: PlanSaid = UNREAD) {
  const values = new Map<string, unknown>();
  const clock = { at: START };
  const spend = new AccountSpend({
    storage: {
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => void values.set(key, value),
        delete: (key: string) => values.delete(key),
      },
    } as unknown as AccountSpendHost["storage"],
    now: () => clock.at,
    ...planSaidBy(source, own),
    log: () => undefined,
    alert: () => undefined,
  });
  return { spend, clock };
}

/** The ledger of a standalone server whose configuration says `value`. */
function standalone(value: string | null | undefined) {
  const services = servicesFor({ SYLO_ENV: "standalone", SPEND_DAY_USD: value });
  return ledger(services.planSource);
}

describe("SPEND_DAY_USD", () => {
  it("is 20 dollars a day, and 20,000 calls, when unset, null as workerd binds an unset variable, or empty", () => {
    expect(DEFAULT_SPEND_DAY_USD).toBe(20);
    for (const value of [undefined, null, ""]) {
      expect(readSpendDay(value), String(value)).toEqual({ day: { usd: 20, calls: 20_000 }, unreadable: false });
    }
  });

  it("takes a positive number of dollars, with a thousand calls to the dollar, the paid plans' and Max's ratio", () => {
    expect(readSpendDay("2")).toEqual({ day: { usd: 2, calls: 2000 }, unreadable: false });
    expect(readSpendDay("7.5")).toEqual({ day: { usd: 7.5, calls: 7500 }, unreadable: false });
    expect(readSpendDay("0.29")).toEqual({ day: { usd: 0.29, calls: 290 }, unreadable: false });
    expect(readSpendDay("0.0001")).toEqual({ day: { usd: 0.0001, calls: 1 }, unreadable: false });
    expect(readSpendDay("500")).toEqual({ day: { usd: 500, calls: 500_000 }, unreadable: false });
    expect(SPEND_DAY_CALLS_PER_USD).toBe(MAX_PLAN_DAY.calls / MAX_PLAN_DAY.usd);
    expect(SPEND_DAY_CALLS_PER_USD).toBe(ACCOUNT_SPEND.paid.calls / ACCOUNT_SPEND.paid.usd);
  });

  it("is no ceiling at all for off", () => {
    expect(readSpendDay("off")).toEqual({ day: { usd: Number.POSITIVE_INFINITY, calls: Number.POSITIVE_INFINITY }, unreadable: false });
  });

  // Each class a value outside the closed set can fall in: never no ceiling, never another ceiling than the default, always marked.
  it.for<[string, readonly string[]]>([
    ["zero", ["0", "0.0", "00", "0.000"]],
    ["negative", ["-1", "-0.5", "-20"]],
    ["exponent or a word for a number", ["1e3", "2E1", "Infinity", "NaN", "0x14"]],
    ["the word in another case, or another word", ["OFF", "Off", " off", "off ", "none", "unlimited", "no"]],
    ["spaces", [" 20", "20 ", "2 0", " "]],
    ["a sign, a unit or a separator", ["+20", "$20", "20$", "20usd", "1,000", "1_000", "20.", ".5"]],
    ["garbage", ["twenty", ".", "-", "20 dollars", "\u0000"]],
    ["too large to be a number", ["9".repeat(400)]],
  ])("reads a value of the class %s as the default, marked unreadable", ([, values]) => {
    for (const value of values) {
      expect(readSpendDay(value), JSON.stringify(value)).toEqual({ day: { usd: 20, calls: 20_000 }, unreadable: true });
      expect(spendDayOf(value), JSON.stringify(value)).toEqual({ usd: 20, calls: 20_000 });
    }
  });

  it("marks nothing it can read: unset, off and plain positive decimals", () => {
    for (const value of [undefined, null, "", "off", "5", "0.5", "1000"]) {
      expect(readSpendDay(value).unreadable, String(value)).toBe(false);
    }
  });
});

describe("the account's ledger on a standalone server", () => {
  it("refuses the next paid call once the day reaches the ceiling in dollars", () => {
    const { spend } = standalone("2");
    spend.as("chat").record(1.99, 1);
    expect(spend.limit()).toBeUndefined();
    spend.as("chat").record(0.01, 1);
    expect(spend.limit()).toBe<SpendLimit>("day");
    expect(spend.allows()).toBe(false);
  });

  it("refuses the next paid call once the day reaches the ceiling in calls, at a thousand to the dollar", () => {
    const { spend } = standalone("2");
    spend.as("chat").record(0, 1999);
    expect(spend.limit()).toBeUndefined();
    spend.as("chat").record(0, 1);
    expect(spend.limit()).toBe<SpendLimit>("day");
  });

  it("holds an account with nothing set to 20 dollars a day, and gives the next UTC day back", () => {
    const { spend, clock } = standalone(undefined);
    spend.as("chat").record(19.99, 1);
    expect(spend.limit()).toBeUndefined();
    spend.as("chat").record(0.01, 1);
    expect(spend.limit()).toBe<SpendLimit>("day");
    clock.at += DAY;
    expect(spend.limit()).toBeUndefined();
  });

  it("never refuses for off, however much a day takes", () => {
    const { spend } = standalone("off");
    spend.as("chat").record(10_000, 1_000_000);
    expect(spend.limit()).toBeUndefined();
    expect(spend.allowsOwn()).toBe(true);
  });

  it("holds an account to the default day where the value does not read: paid calls up to it, the person's own model included, and not past it", () => {
    for (const value of ["20 dollars", "0", "OFF"]) {
      const { spend } = standalone(value);
      expect(spend.limit(), value).toBeUndefined();
      expect(spend.allowsOwn(), value).toBe(true);
      spend.as("chat").record(19.99, 19_000);
      expect(spend.limit(), value).toBeUndefined();
      spend.as("chat").record(0.01, 1);
      expect(spend.limit(), value).toBe<SpendLimit>("day");
    }
  });

  it("never runs out of week: a full day every day for two weeks is refused only by each day's ceiling", () => {
    const { spend, clock } = standalone(undefined);
    for (let day = 0; day < 14; day += 1) {
      expect(spend.limit(), `day ${day}`).toBeUndefined();
      spend.as("chat").record(20, 1);
      expect(spend.limit(), `day ${day}`).toBe<SpendLimit>("day");
      clock.at += DAY;
    }
    expect(spend.sparks()).toMatchObject({ plan: "max", limit: Number.MAX_SAFE_INTEGER });
    expect(clock.at - START).toBeGreaterThan(WEEK_MS);
  });

  it("reads none of the place's own plan, so no plan is asked of the backend and ADMIN_ACCOUNTS moves nothing", () => {
    const { spend } = standalone("5");
    spend.as("chat").record(1, 1);
    expect(spend.limit()).toBeUndefined();
    expect(spend.sparks().plan).toBe("max");
    expect(planSaidBy({ day: { usd: 5, calls: 5000 } }, UNREAD).plan()).toBe(CONFIGURED_PLAN);
  });
});

describe("the plan a place's ledger reads", () => {
  const own: PlanSaid = { ceiling: () => ({ usd: 6, calls: 6000 }), plan: () => ({ id: "plus", sparksPerWeek: 1, known: true }) };

  it("is the place's own lookup in the cloud, and the relay's at a home, whatever SPEND_DAY_USD says", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment, SPEND_DAY_USD: "1" }).planSource, deployment).toBe("own");
    }
    expect(servicesFor({ SYLO_ENV: "home", SPEND_DAY_USD: "1" }).planSource).toBe("relay");
    expect(planSaidBy("own", own)).toEqual({ ceiling: own.ceiling, plan: own.plan, relayPlan: false });
    expect(planSaidBy("relay", own)).toEqual({ ceiling: own.ceiling, plan: own.plan, relayPlan: true });
  });

  it("is the configured day on a standalone server", () => {
    expect(servicesFor({ SYLO_ENV: "standalone" }).planSource).toEqual({ day: { usd: 20, calls: 20_000 } });
    expect(servicesFor({ SYLO_ENV: "standalone", SPEND_DAY_USD: "5" }).planSource).toEqual({ day: { usd: 5, calls: 5000 } });
    expect(ledger({ day: { usd: 5, calls: 5000 } }).spend.sparks().plan).toBe("max");
  });
});
